import { randomUUID } from "node:crypto";

import { getInstinctConfig, type InstinctConfig } from "./config";

export type InstinctTransportRequest = {
  envelopeId: string;
  prompt: string;
  timeoutMs?: number;
};

export type InstinctTransportResponse = {
  envelopeId: string;
  text: string;
  latencyMs: number;
};

export interface InstinctTransport {
  sendTurn(request: InstinctTransportRequest): Promise<InstinctTransportResponse>;
}

export class InstinctTransportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InstinctTransportError";
  }
}

export function createHttpInstinctTransport(
  configOverride?: Pick<InstinctConfig, "bridgeUrl" | "bridgeToken" | "turnTimeoutMs">,
): InstinctTransport {
  const cfg = configOverride ?? getInstinctConfig();

  return {
    async sendTurn(request: InstinctTransportRequest): Promise<InstinctTransportResponse> {
      if (!cfg.bridgeUrl || !cfg.bridgeToken) {
        throw new InstinctTransportError(
          "INSTINCT_NOT_CONFIGURED",
          "Instinct bridge URL or token is not configured",
        );
      }

      const timeoutMs = request.timeoutMs ?? cfg.turnTimeoutMs;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const started = Date.now();

      try {
        const response = await fetch(`${cfg.bridgeUrl}/v1/instinct/turn`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.bridgeToken}`,
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Request-Id": randomUUID(),
          },
          body: JSON.stringify({
            envelopeId: request.envelopeId,
            prompt: request.prompt,
            timeoutMs,
          }),
          cache: "no-store",
          signal: controller.signal,
        });

        const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (!response.ok || !payload || payload.ok !== true) {
          const code =
            typeof payload?.error === "string"
              ? payload.error
              : `INSTINCT_HTTP_${response.status}`;
          throw new InstinctTransportError(code, `Instinct bridge error: ${code}`);
        }

        if (payload.envelopeId !== request.envelopeId) {
          throw new InstinctTransportError(
            "INSTINCT_ENVELOPE_MISMATCH",
            "Instinct bridge returned a mismatched envelopeId",
          );
        }

        const text = typeof payload.text === "string" ? payload.text : "";
        if (!text.trim()) {
          throw new InstinctTransportError(
            "INSTINCT_EMPTY_RESPONSE",
            "Instinct bridge returned an empty response",
          );
        }

        return {
          envelopeId: request.envelopeId,
          text,
          latencyMs:
            typeof payload.latencyMs === "number"
              ? payload.latencyMs
              : Date.now() - started,
        };
      } catch (error) {
        if (error instanceof InstinctTransportError) throw error;
        if (error instanceof Error && error.name === "AbortError") {
          throw new InstinctTransportError("INSTINCT_TIMEOUT", "Instinct turn timed out");
        }
        throw new InstinctTransportError(
          "INSTINCT_TRANSPORT_FAILED",
          error instanceof Error ? error.message : "Unknown transport error",
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
