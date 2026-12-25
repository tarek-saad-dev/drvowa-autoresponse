import { randomBytes } from "node:crypto";

import type { AiReplyRequest } from "@/modules/ai/provider";
import type { IntegrationManifest } from "@/modules/integrations/contracts";
import {
  messageReferencesOtherPhone,
  UNAUTHORIZED_OTHER_PHONE_REPLY,
} from "@/modules/integrations/customer-tool-policy";
import * as integrationRepo from "@/modules/integrations/repository";

import {
  getInstinctConfig,
  resolveInstinctExecutionMode,
  type InstinctBrainMode,
  type InstinctConfig,
} from "./config";
import {
  buildSealedEnvelopePrompt,
  parseInstinctDirective,
  type InstinctToolStepRecord,
} from "./envelope";
import {
  InstinctToolBroker,
  type InstinctToolAuditEntry,
  type InstinctToolBrokerDeps,
} from "./tool-broker";
import {
  createHttpInstinctTransport,
  type InstinctTransport,
} from "./transport";

export type InstinctTurnResult = {
  envelopeId: string;
  mode: Exclude<InstinctBrainMode, "off">;
  replyText: string;
  structured: boolean;
  stepsUsed: number;
  toolAudit: InstinctToolAuditEntry[];
  totalLatencyMs: number;
};

function cairoDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const lookup = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${lookup("year")}-${lookup("month")}-${lookup("day")}`;
}

function parseManifest(raw: string | null | undefined): IntegrationManifest | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as IntegrationManifest;
  } catch {
    return null;
  }
}

export async function runInstinctTurn(params: {
  businessId: string;
  conversationId: string;
  verifiedCallerPhone: string | null;
  verifiedCallerName?: string | null;
  agent: AiReplyRequest["agent"];
  knowledge: AiReplyRequest["knowledge"];
  recentMessages: AiReplyRequest["recentMessages"];
  executionMode: Exclude<InstinctBrainMode, "off">;
  beforeWrite?: () => Promise<boolean>;
  config?: InstinctConfig;
  transport?: InstinctTransport;
  brokerDeps?: InstinctToolBrokerDeps;
}): Promise<InstinctTurnResult> {
  const started = Date.now();
  const config = params.config ?? getInstinctConfig();
  const transport = params.transport ?? createHttpInstinctTransport(config);
  const envelopeId = `env_${randomBytes(12).toString("hex")}`;

  const integration = await integrationRepo
    .getIntegrationByType({
      businessId: params.businessId,
      type: integrationRepo.INTEGRATION_TYPE_DRVO_ERP,
    })
    .catch(() => null);
  const activeIntegration =
    integration && integration.status === "ACTIVE" ? integration : null;
  const manifest = parseManifest(activeIntegration?.capabilitiesJson);

  const latestInbound = [...params.recentMessages]
    .reverse()
    .find((m) => m.direction === "INBOUND");
  const latestMessageKey = String(
    latestInbound?.messageId ??
      `${latestInbound?.createdAtUtc ?? ""}:${latestInbound?.textContent ?? ""}`,
  );

  const broker = new InstinctToolBroker(
    {
      businessId: params.businessId,
      conversationId: params.conversationId,
      latestMessageKey,
      verifiedCallerPhone: params.verifiedCallerPhone,
      verifiedCallerName: params.verifiedCallerName,
      executionMode: params.executionMode,
      integration: activeIntegration,
      manifest,
      beforeWrite: params.beforeWrite,
    },
    params.brokerDeps,
  );

  const priorSteps: InstinctToolStepRecord[] = [];
  const toolAudit: InstinctToolAuditEntry[] = [];
  const todayCairo = cairoDate(new Date());
  const latestCustomerText = latestInbound?.textContent?.trim() ?? "";

  for (let step = 1; step <= config.maxToolSteps; step++) {
    const stepEnvelopeId = `${envelopeId}_s${step}`;
    const prompt = buildSealedEnvelopePrompt({
      envelopeId: stepEnvelopeId,
      businessId: params.businessId,
      conversationId: params.conversationId,
      verifiedCallerPhone: params.verifiedCallerPhone,
      verifiedCallerName: params.verifiedCallerName,
      todayCairo,
      agent: params.agent,
      knowledge: params.knowledge,
      recentMessages: params.recentMessages,
      allowedTools: broker.getAllowedTools(),
      priorSteps,
    });

    const response = await transport.sendTurn({
      envelopeId: stepEnvelopeId,
      prompt,
      timeoutMs: config.turnTimeoutMs,
    });

    const directive = parseInstinctDirective(response.text);
    if (!directive) {
      throw new Error("INSTINCT_UNPARSEABLE_DIRECTIVE");
    }

    if (directive.type === "reply") {
      return {
        envelopeId,
        mode: params.executionMode,
        replyText: directive.text,
        structured: directive.structured,
        stepsUsed: step,
        toolAudit,
        totalLatencyMs: Date.now() - started,
      };
    }

    // Extra defense: if the latest message mentions another phone number and
    // Instinct tries a lookup/cancel/reschedule tool, short-circuit immediately.
    if (
      (directive.tool === "booking.get_upcoming" ||
        directive.tool === "booking.get_by_code" ||
        directive.tool === "booking.cancel" ||
        directive.tool === "booking.reschedule") &&
      messageReferencesOtherPhone(latestCustomerText, params.verifiedCallerPhone)
    ) {
      toolAudit.push({
        step,
        tool: directive.tool,
        mode: directive.tool.startsWith("booking.get_") ? "READ" : "WRITE",
        outcome: "DENIED_POLICY",
        code: "UNAUTHORIZED_OTHER_PHONE",
        latencyMs: 0,
      });
      return {
        envelopeId,
        mode: params.executionMode,
        replyText: UNAUTHORIZED_OTHER_PHONE_REPLY,
        structured: true,
        stepsUsed: step,
        toolAudit,
        totalLatencyMs: Date.now() - started,
      };
    }

    const toolRes = await broker.execute({
      step,
      tool: directive.tool,
      input: directive.input,
      customerConfirmed: directive.customerConfirmed,
    });
    toolAudit.push(toolRes.audit);

    if (toolRes.shortCircuitReply) {
      return {
        envelopeId,
        mode: params.executionMode,
        replyText: toolRes.shortCircuitReply,
        structured: true,
        stepsUsed: step,
        toolAudit,
        totalLatencyMs: Date.now() - started,
      };
    }

    priorSteps.push({
      step,
      tool: directive.tool,
      input: directive.input,
      result: {
        ok: toolRes.ok,
        dryRun: toolRes.dryRun ?? false,
        code: toolRes.code ?? null,
        data: toolRes.data ?? null,
      },
    });
  }

  throw new Error("INSTINCT_MAX_TOOL_STEPS_EXCEEDED");
}

/**
 * Best-effort Shadow Mode runner: executes Instinct in isolated dry-run mode
 * ONLY when `INSTINCT_BRAIN_MODE=shadow` AND the caller phone is in
 * `INSTINCT_SHADOW_PHONES`. Never throws and never affects live replies.
 */
export async function runInstinctShadowIfEligible(params: {
  businessId: string;
  conversationId: string;
  jobId: string;
  verifiedCallerPhone: string | null;
  verifiedCallerName?: string | null;
  agent: AiReplyRequest["agent"];
  knowledge: AiReplyRequest["knowledge"];
  recentMessages: AiReplyRequest["recentMessages"];
  liveReplyText: string;
  liveModel: string;
  logger?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
  config?: InstinctConfig;
  transport?: InstinctTransport;
}): Promise<InstinctTurnResult | null> {
  const config = params.config ?? getInstinctConfig();
  const mode = resolveInstinctExecutionMode({
    businessId: params.businessId,
    callerPhone: params.verifiedCallerPhone,
    config,
  });

  if (mode !== "shadow") {
    return null;
  }

  const logger = params.logger ?? console;
  try {
    const result = await runInstinctTurn({
      businessId: params.businessId,
      conversationId: params.conversationId,
      verifiedCallerPhone: params.verifiedCallerPhone,
      verifiedCallerName: params.verifiedCallerName,
      agent: params.agent,
      knowledge: params.knowledge,
      recentMessages: params.recentMessages,
      executionMode: "shadow",
      config,
      transport: params.transport,
    });

    logger.info("[instinct-shadow] completed", {
      businessId: params.businessId,
      conversationId: params.conversationId,
      jobId: params.jobId,
      envelopeId: result.envelopeId,
      liveModel: params.liveModel,
      liveReplyPreview: params.liveReplyText.slice(0, 300),
      instinctReplyPreview: result.replyText.slice(0, 300),
      structured: result.structured,
      stepsUsed: result.stepsUsed,
      toolAudit: result.toolAudit,
      totalLatencyMs: result.totalLatencyMs,
    });
    return result;
  } catch (error) {
    logger.warn("[instinct-shadow] failed", {
      businessId: params.businessId,
      conversationId: params.conversationId,
      jobId: params.jobId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}
