import { createHash, randomUUID } from "node:crypto";

import { callIntegrationTool } from "@/modules/integrations/connector-client";
import type {
  IntegrationManifest,
  IntegrationToolDefinition,
} from "@/modules/integrations/contracts";
import {
  enforceCustomerToolCallPolicy,
  filterCustomerBotTools,
} from "@/modules/integrations/customer-tool-policy";
import { invokeDrvoErpTool } from "@/modules/integrations/service";
import type { Integration } from "@/types/domain";

import type { InstinctBrainMode } from "./config";

export type InstinctToolAuditEntry = {
  step: number;
  tool: string;
  mode: "READ" | "WRITE" | "UNKNOWN";
  outcome:
    | "EXECUTED"
    | "DRY_RUN"
    | "DENIED_POLICY"
    | "DENIED_CONFIRMATION"
    | "DENIED_LEASE"
    | "TOOL_NOT_FOUND"
    | "ERP_ERROR";
  code?: string;
  latencyMs: number;
};

export type BrokerToolResult = {
  ok: boolean;
  dryRun?: boolean;
  code?: string;
  /** Authoritative short-circuit reply (e.g. "غير مصرح") that bypasses further AI turns. */
  shortCircuitReply?: string;
  data?: unknown;
  audit: InstinctToolAuditEntry;
};

export type InstinctToolBrokerDeps = {
  callReadTool?: typeof callIntegrationTool;
  invokeWriteTool?: typeof invokeDrvoErpTool;
};

export class InstinctToolBroker {
  private readonly allowedTools: Map<string, IntegrationToolDefinition>;
  private readonly callReadTool: typeof callIntegrationTool;
  private readonly invokeWriteTool: typeof invokeDrvoErpTool;

  constructor(
    private readonly params: {
      businessId: string;
      conversationId: string;
      latestMessageKey: string;
      verifiedCallerPhone: string | null;
      verifiedCallerName?: string | null;
      executionMode: Exclude<InstinctBrainMode, "off">;
      integration: Integration | null;
      manifest: IntegrationManifest | null;
      beforeWrite?: () => Promise<boolean>;
    },
    deps?: InstinctToolBrokerDeps,
  ) {
    const filtered = filterCustomerBotTools(params.manifest?.tools ?? []);
    this.allowedTools = new Map(filtered.map((t) => [t.name, t]));
    this.callReadTool = deps?.callReadTool ?? callIntegrationTool;
    this.invokeWriteTool = deps?.invokeWriteTool ?? invokeDrvoErpTool;
  }

  getAllowedTools(): IntegrationToolDefinition[] {
    return [...this.allowedTools.values()];
  }

  async execute(args: {
    step: number;
    tool: string;
    input: Record<string, unknown>;
    customerConfirmed: boolean;
  }): Promise<BrokerToolResult> {
    const started = Date.now();
    const def = this.allowedTools.get(args.tool);

    if (!def || !this.params.integration) {
      return {
        ok: false,
        code: "TOOL_NOT_ALLOWED_OR_UNAVAILABLE",
        audit: {
          step: args.step,
          tool: args.tool,
          mode: "UNKNOWN",
          outcome: "TOOL_NOT_FOUND",
          code: "TOOL_NOT_ALLOWED_OR_UNAVAILABLE",
          latencyMs: Date.now() - started,
        },
      };
    }

    const policy = enforceCustomerToolCallPolicy({
      tool: def,
      input: args.input,
      verifiedCallerPhone: this.params.verifiedCallerPhone,
      verifiedCallerName: this.params.verifiedCallerName,
    });

    if (!policy.ok) {
      return {
        ok: false,
        code: policy.code,
        shortCircuitReply: policy.replyText,
        audit: {
          step: args.step,
          tool: def.name,
          mode: def.mode,
          outcome: "DENIED_POLICY",
          code: policy.code,
          latencyMs: Date.now() - started,
        },
      };
    }

    if (def.mode === "READ") {
      try {
        const res = await this.callReadTool({
          integration: this.params.integration,
          tool: def.name,
          input: policy.sanitizedInput,
          requestId: randomUUID(),
        });
        return {
          ok: res.ok,
          code: res.ok ? undefined : res.error?.code ?? "ERP_READ_FAILED",
          data: res.data,
          audit: {
            step: args.step,
            tool: def.name,
            mode: "READ",
            outcome: res.ok ? "EXECUTED" : "ERP_ERROR",
            code: res.ok ? undefined : res.error?.code ?? "ERP_READ_FAILED",
            latencyMs: Date.now() - started,
          },
        };
      } catch {
        return {
          ok: false,
          code: "ERP_READ_EXCEPTION",
          audit: {
            step: args.step,
            tool: def.name,
            mode: "READ",
            outcome: "ERP_ERROR",
            code: "ERP_READ_EXCEPTION",
            latencyMs: Date.now() - started,
          },
        };
      }
    }

    // WRITE path
    if (def.approval === "CUSTOMER_CONFIRM" && !args.customerConfirmed) {
      return {
        ok: false,
        code: "CUSTOMER_CONFIRMATION_REQUIRED",
        audit: {
          step: args.step,
          tool: def.name,
          mode: "WRITE",
          outcome: "DENIED_CONFIRMATION",
          code: "CUSTOMER_CONFIRMATION_REQUIRED",
          latencyMs: Date.now() - started,
        },
      };
    }

    // In SHADOW mode, NEVER mutate Cashier! Record a dry-run audit entry instead.
    if (this.params.executionMode === "shadow") {
      return {
        ok: true,
        dryRun: true,
        data: {
          dryRun: true,
          note: "Shadow mode: write validated by DRVO gatekeeper but NOT executed in ERP.",
          tool: def.name,
          sanitizedInput: policy.sanitizedInput,
        },
        audit: {
          step: args.step,
          tool: def.name,
          mode: "WRITE",
          outcome: "DRY_RUN",
          latencyMs: Date.now() - started,
        },
      };
    }

    const stillAuthorized = this.params.beforeWrite
      ? await this.params.beforeWrite().catch(() => false)
      : false;
    if (!stillAuthorized) {
      return {
        ok: false,
        code: "BOT_PAUSED_OR_LEASE_LOST",
        audit: {
          step: args.step,
          tool: def.name,
          mode: "WRITE",
          outcome: "DENIED_LEASE",
          code: "BOT_PAUSED_OR_LEASE_LOST",
          latencyMs: Date.now() - started,
        },
      };
    }

    const idempotencyKey = createHash("sha256")
      .update(
        JSON.stringify([
          this.params.businessId,
          this.params.conversationId,
          this.params.latestMessageKey,
          def.name,
          policy.sanitizedInput,
        ]),
      )
      .digest("hex")
      .slice(0, 40);

    try {
      const res = await this.invokeWriteTool({
        businessId: this.params.businessId,
        tool: def.name,
        input: { ...policy.sanitizedInput, idempotencyKey },
        requestId: idempotencyKey,
        customerConfirmed: true,
      });
      return {
        ok: res.ok,
        code: res.ok ? undefined : res.error?.code ?? "ERP_WRITE_FAILED",
        data: res.data,
        audit: {
          step: args.step,
          tool: def.name,
          mode: "WRITE",
          outcome: res.ok ? "EXECUTED" : "ERP_ERROR",
          code: res.ok ? undefined : res.error?.code ?? "ERP_WRITE_FAILED",
          latencyMs: Date.now() - started,
        },
      };
    } catch {
      return {
        ok: false,
        code: "ERP_WRITE_EXCEPTION",
        audit: {
          step: args.step,
          tool: def.name,
          mode: "WRITE",
          outcome: "ERP_ERROR",
          code: "ERP_WRITE_EXCEPTION",
          latencyMs: Date.now() - started,
        },
      };
    }
  }
}
