export type IntegrationToolMode = "READ" | "WRITE";
export type IntegrationToolApproval =
  | "AUTO"
  | "CUSTOMER_CONFIRM"
  | "HUMAN_APPROVAL";
export type IntegrationToolAudience = "CUSTOMER_BOT" | "CRM_SYNC" | "INTERNAL";

export type IntegrationToolDefinition = {
  name: string;
  description: string;
  mode: IntegrationToolMode;
  approval: IntegrationToolApproval;
  audience?: IntegrationToolAudience;
  inputSchema?: Record<string, unknown>;
};

export type IntegrationManifest = {
  contractVersion: "drvowa-erp-v1";
  provider: string;
  providerVersion?: string | null;
  capabilities: string[];
  tools: IntegrationToolDefinition[];
};

export type IntegrationToolCallResult = {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: {
    code: string;
    message: string;
  };
};
