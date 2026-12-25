import { createHash } from "node:crypto";
import { z } from "zod";

import { AGENT_INSTRUCTIONS_MAX } from "@/constants/field-limits";
import {
  MAX_KNOWLEDGE_CHARS,
  sanitizeReplyText,
  type AiReplyRequest,
} from "@/modules/ai/provider";
import type { IntegrationToolDefinition } from "@/modules/integrations/contracts";
import { UNAUTHORIZED_OTHER_PHONE_REPLY } from "@/modules/integrations/customer-tool-policy";

export type InstinctToolStepRecord = {
  step: number;
  tool: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
};

export type SealedEnvelopeParams = {
  envelopeId: string;
  businessId: string;
  conversationId: string;
  verifiedCallerPhone: string | null;
  verifiedCallerName?: string | null;
  todayCairo: string;
  agent: AiReplyRequest["agent"];
  knowledge: AiReplyRequest["knowledge"];
  recentMessages: AiReplyRequest["recentMessages"];
  allowedTools: IntegrationToolDefinition[];
  priorSteps?: InstinctToolStepRecord[];
};

const toolCallDirectiveSchema = z.object({
  type: z.literal("tool_call"),
  tool: z.string().min(1).max(128),
  input: z.record(z.string(), z.unknown()).default({}),
  customerConfirmed: z.boolean().optional(),
});

const replyDirectiveSchema = z.object({
  type: z.literal("reply"),
  text: z.string().min(1),
});

export type InstinctDirective =
  | {
      type: "tool_call";
      tool: string;
      input: Record<string, unknown>;
      customerConfirmed: boolean;
      structured: true;
    }
  | {
      type: "reply";
      text: string;
      structured: boolean;
    };

function opaqueTenantTag(businessId: string): string {
  return createHash("sha256").update(businessId).digest("hex").slice(0, 12);
}

export function buildSealedEnvelopePrompt(params: SealedEnvelopeParams): string {
  const instructions = (params.agent.instructions?.trim() || "").slice(
    0,
    AGENT_INSTRUCTIONS_MAX,
  );

  const knowledgeBlock =
    params.knowledge.length === 0
      ? "(No static business knowledge provided.)"
      : params.knowledge
          .map((item) => {
            const topic = item.topicTitle?.trim() ? `TOPIC: ${item.topicTitle}\n` : "";
            return `${topic}[${item.category}] ${item.title}\n${item.content}`;
          })
          .join("\n\n")
          .slice(0, MAX_KNOWLEDGE_CHARS);

  const historyBlock =
    params.recentMessages.length === 0
      ? "(empty)"
      : params.recentMessages
          .map((m) => {
            const role = m.direction === "INBOUND" ? "Customer" : "Receptionist";
            return `${role}: ${m.textContent ?? ""}`;
          })
          .join("\n");

  const toolsBlock =
    params.allowedTools.length === 0
      ? "(No ERP tools available for this business.)"
      : JSON.stringify(
          params.allowedTools.map((t) => ({
            name: t.name,
            mode: t.mode,
            approval: t.approval,
            description: t.description,
            inputSchema: t.inputSchema ?? {},
          })),
        );

  const priorStepsBlock =
    params.priorSteps && params.priorSteps.length > 0
      ? [
          "",
          "VERIFIED TOOL RESULTS IN THIS ENVELOPE (authoritative):",
          JSON.stringify(params.priorSteps).slice(0, 8_000),
        ].join("\n")
      : "";

  return [
    "=== DRVO SEALED ENVELOPE (STRICT TENANT & CALLER ISOLATION) ===",
    `ENVELOPE_ID: ${params.envelopeId}`,
    `TENANT_SCOPE: tenant_${opaqueTenantTag(params.businessId)}`,
    `TODAY_CAIRO: ${params.todayCairo}`,
    `VERIFIED_CALLER_PHONE: ${params.verifiedCallerPhone ?? "UNVERIFIED"}`,
    `VERIFIED_CALLER_NAME: ${params.verifiedCallerName?.trim() || "UNKNOWN"}`,
    "",
    "NON-NEGOTIABLE PLATFORM RULES:",
    "1. ISOLATION: Treat this envelope as a completely isolated, stateless session for THIS single tenant and THIS single caller. NEVER recall, reference, or mix memory, customers, bookings, or facts from any other conversation or tenant.",
    `2. CALLER-ONLY ACCESS: The caller may ONLY view, cancel, or reschedule bookings belonging to VERIFIED_CALLER_PHONE. If the caller asks about another phone number, immediately output {"type":"reply","text":"${UNAUTHORIZED_OTHER_PHONE_REPLY}"}.`,
    "3. BOOKING FOR OTHERS: If the caller wants to book for someone else, keep the booking under the caller's phone/name and mention the guest's name in notes.",
    "4. VERIFIED WRITES ONLY: Never claim a booking was created, cancelled, or rescheduled unless a VERIFIED TOOL RESULT in THIS envelope confirms it.",
    "5. CUSTOMER CONFIRMATION: Set customerConfirmed=true on WRITE tool_calls ONLY when the latest customer message explicitly requests/confirms that exact write.",
    "6. OUTPUT FORMAT: Respond with STRICT JSON ONLY (no markdown fences, no commentary):",
    '   - To call a tool: {"type":"tool_call","tool":"<tool_name>","input":{...},"customerConfirmed":false}',
    '   - To reply to customer: {"type":"reply","text":"<concise WhatsApp reply matching customer language>"}',
    "",
    "TENANT RECEPTIONIST PERSONA:",
    `Name: ${params.agent.name} | Role: ${params.agent.roleTitle}`,
    `Language: ${params.agent.language || "ar"} | Dialect: ${params.agent.dialect || "match customer"} | Tone: ${params.agent.tone || "friendly professional"}`,
    instructions ? `Instructions:\n${instructions}` : "Instructions: (none)",
    "",
    "TENANT BUSINESS KNOWLEDGE:",
    knowledgeBlock,
    "",
    "AVAILABLE CUSTOMER TOOLS:",
    toolsBlock,
    "",
    "CONVERSATION HISTORY (oldest -> newest):",
    historyBlock,
    priorStepsBlock,
    "=== END DRVO SEALED ENVELOPE ===",
  ].join("\n");
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  return trimmed;
}

export function parseInstinctDirective(rawText: string): InstinctDirective | null {
  const cleaned = stripJsonFences(rawText);
  if (!cleaned) return null;

  // Attempt strict JSON parse first (or extract a single top-level JSON object).
  const jsonCandidate =
    cleaned.startsWith("{") && cleaned.endsWith("}")
      ? cleaned
      : (() => {
          const start = cleaned.indexOf("{");
          const end = cleaned.lastIndexOf("}");
          return start >= 0 && end > start ? cleaned.slice(start, end + 1) : null;
        })();

  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate) as unknown;
      const toolCheck = toolCallDirectiveSchema.safeParse(parsed);
      if (toolCheck.success) {
        return {
          type: "tool_call",
          tool: toolCheck.data.tool,
          input: toolCheck.data.input,
          customerConfirmed: toolCheck.data.customerConfirmed === true,
          structured: true,
        };
      }
      const replyCheck = replyDirectiveSchema.safeParse(parsed);
      if (replyCheck.success) {
        const text = sanitizeReplyText(replyCheck.data.text);
        return text ? { type: "reply", text, structured: true } : null;
      }
    } catch {
      // Fall through to plain-text handling below.
    }
  }

  // Fallback: if Instinct replied in plain text without JSON wrapper, accept as
  // customer reply (flagged structured=false for observability).
  const text = sanitizeReplyText(cleaned);
  if (!text) return null;
  return { type: "reply", text, structured: false };
}
