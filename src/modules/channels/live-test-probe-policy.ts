import { derivePhoneNormalized, normalizeInboundContent, parseOptionalUtc, type InboundWhatsAppDto } from "@/modules/messaging/content";
import { classifyBlockedWhatsAppSource } from "@/modules/messaging/whatsapp-source-guard";
import { liveTestProbeText, type LiveTestChallenge, type LiveTestEvidence } from "./live-test-proof";

type ProbeDirection = "outbound" | "inbound";
export type MatchedProbe = {
  direction: ProbeDirection;
  observation: NonNullable<LiveTestEvidence["customerReceive"]>;
};

/** Parse only the exact reserved synthetic message format; never infer from arbitrary text. */
export function extractLiveTestToken(content: unknown): string | null {
  const text = normalizeInboundContent(content).textContent ?? "";
  return /^DRVO readiness check: ([a-f0-9]{48})(?:\nمرحبًا، ما الخدمات التي يقدمها هذا النشاط؟)?$/.exec(text)?.[1] ?? null;
}

/** Trusted S2S DTO only. History, groups, wrong peer/account, stale attempts and unknown LIDs never prove receipt. */
export function matchLiveTestProbe(challenge: LiveTestChallenge, dto: InboundWhatsAppDto, now: number): MatchedProbe | null {
  if (!Number.isFinite(now) || now < challenge.startedAt || now >= challenge.expiresAt
    || dto.fromMe || dto.isGroup || dto.upsertType.toLowerCase() !== "notify"
    || classifyBlockedWhatsAppSource(dto) || !dto.providerMessageId.trim()
    || extractLiveTestToken(dto.content) !== challenge.token) return null;
  // WhatsApp provider timestamps may be second-resolution. Require original
  // timestamps, not the HTTP delivery time alone, to reject historic replays.
  const providerAt = parseOptionalUtc(dto.messageTimestamp)?.getTime();
  const receivedAt = parseOptionalUtc(dto.receivedAt)?.getTime();
  const earliest = Math.floor(challenge.startedAt / 1000) * 1000;
  if (providerAt === undefined || receivedAt === undefined
    || providerAt < earliest || receivedAt < earliest
    || providerAt >= challenge.expiresAt || receivedAt >= challenge.expiresAt
    || providerAt > now + 1000 || receivedAt > now + 1000) return null;
  const rawPhone = derivePhoneNormalized(dto.externalContactKey);
  if (!rawPhone) return null;
  const peerPhone = "+" + rawPhone;
  const text = normalizeInboundContent(dto.content).textContent;
  const direction: ProbeDirection | null =
    dto.accountKey === challenge.diagnostic.accountKey && peerPhone === challenge.customer.phone
      && text === liveTestProbeText(challenge, "outbound") ? "outbound"
    : dto.accountKey === challenge.customer.accountKey && peerPhone === challenge.diagnostic.phone
      && text === liveTestProbeText(challenge, "inbound") ? "inbound" : null;
  if (!direction || text === null) return null;
  return {direction, observation:{accountKey:dto.accountKey,peerPhone,providerId:dto.providerMessageId,
    text,at:now,live:true,fromMe:false,isGroup:false}};
}
