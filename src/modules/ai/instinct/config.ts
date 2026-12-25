import { normalizePhoneDigits } from "@/modules/integrations/customer-tool-policy";

export type InstinctBrainMode = "off" | "shadow" | "live";

export type InstinctConfig = {
  mode: InstinctBrainMode;
  bridgeUrl: string | null;
  bridgeToken: string | null;
  shadowPhones: Set<string>;
  liveBusinessIds: Set<string>;
  turnTimeoutMs: number;
  maxToolSteps: number;
};

function parseCsvSet(raw: string | undefined, normalize?: (v: string) => string): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const val = normalize ? normalize(trimmed) : trimmed;
    if (val) out.add(val);
  }
  return out;
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function getInstinctConfig(
  env: Record<string, string | undefined> = process.env,
): InstinctConfig {
  const rawMode = (env.INSTINCT_BRAIN_MODE ?? "off").trim().toLowerCase();
  const mode: InstinctBrainMode =
    rawMode === "shadow" || rawMode === "live" ? rawMode : "off";

  const bridgeUrl = env.INSTINCT_BRIDGE_URL?.trim().replace(/\/+$/, "") || null;
  const bridgeToken = env.INSTINCT_BRIDGE_TOKEN?.trim() || null;

  return {
    mode,
    bridgeUrl,
    bridgeToken,
    shadowPhones: parseCsvSet(env.INSTINCT_SHADOW_PHONES, normalizePhoneDigits),
    liveBusinessIds: parseCsvSet(env.INSTINCT_LIVE_BUSINESS_IDS, (v) => v.toLowerCase()),
    turnTimeoutMs: clampInt(env.INSTINCT_TURN_TIMEOUT_MS, 25_000, 5_000, 90_000),
    maxToolSteps: clampInt(env.INSTINCT_MAX_TOOL_STEPS, 4, 1, 6),
  };
}

export function isPhoneInInstinctShadowAllowlist(
  phone: string | null | undefined,
  config: InstinctConfig = getInstinctConfig(),
): boolean {
  const digits = normalizePhoneDigits(phone);
  if (!digits) return false;
  return config.shadowPhones.has(digits);
}

export function resolveInstinctExecutionMode(params: {
  businessId: string;
  callerPhone: string | null | undefined;
  config?: InstinctConfig;
}): InstinctBrainMode {
  const config = params.config ?? getInstinctConfig();
  if (config.mode === "off" || !config.bridgeUrl || !config.bridgeToken) {
    return "off";
  }

  if (config.mode === "shadow") {
    return isPhoneInInstinctShadowAllowlist(params.callerPhone, config)
      ? "shadow"
      : "off";
  }

  // Live mode requires explicit business allowlist so rollout stays controlled
  // (Phase 2: CUT Salon, Phase 3: Pilot subscriber).
  if (config.liveBusinessIds.has(params.businessId.trim().toLowerCase())) {
    return "live";
  }

  // Fallback to shadow if this phone is in the shadow allowlist.
  if (isPhoneInInstinctShadowAllowlist(params.callerPhone, config)) {
    return "shadow";
  }

  return "off";
}
