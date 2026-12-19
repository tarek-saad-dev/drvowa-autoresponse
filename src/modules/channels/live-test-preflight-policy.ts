import { normalizeLiveTestPhone } from "./live-test-phone";

export type LiveTestPreflightState = "NOT_CONFIGURED" | "NOT_CONNECTED" | "IDENTITY_UNAVAILABLE" | "PHONE_MISMATCH" | "AI_ENABLED" | "IDENTITY_MATCHED";
export function evaluateLiveTestPreflight(params: {
  configuredPhone: string | null;
  ready: boolean;
  state: string;
  linkedPhone?: string | null;
  autoReplyEnabled: boolean;
}): LiveTestPreflightState {
  if (!params.configuredPhone) return "NOT_CONFIGURED";
  if (!params.ready || params.state !== "READY") return "NOT_CONNECTED";
  // Trust only the runtime's explicit linked-phone field; never infer from masked numbers or LIDs.
  const raw = params.linkedPhone?.trim() ?? "";
  const phone = /^\+?[1-9]\d{7,14}$/.test(raw)
    ? normalizeLiveTestPhone(raw.startsWith("+") ? raw : "+" + raw) : null;
  if (!phone) return "IDENTITY_UNAVAILABLE";
  if (phone !== params.configuredPhone) return "PHONE_MISMATCH";
  if (params.autoReplyEnabled) return "AI_ENABLED";
  return "IDENTITY_MATCHED";
}
