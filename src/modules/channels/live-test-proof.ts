/**
 * Server-side readiness proof contract. All observations must come from the
 * authenticated runtime / persisted AI job, never from a browser payload.
 * This module does not send messages or alter tenant conversations.
 */
import { randomBytes } from "node:crypto";

export const LIVE_TEST_TTL_MS = 90_000;
type Session = { accountKey: string; phone: string; connectedAt: string; ready: boolean };
type Step = "waiting" | "verified";
export type LiveTestChallenge = {
  token: string;
  businessId: string;
  channelConnectionId: string;
  configRevision: number;
  customer: Session;
  diagnostic: Session;
  startedAt: number;
  expiresAt: number;
};
type Send = { accountKey: string; peerPhone: string; providerId: string; at: number };
type Receipt = { accountKey: string; providerId: string; status: "DELIVERED" | "UNCONFIRMED" | "UNKNOWN"; at: number };
type Incoming = {
  accountKey: string; peerPhone: string; providerId: string;
  text: string; at: number; live: boolean; fromMe: boolean; isGroup: boolean;
  ingestedMessageId?: string | null;
};
type AiProof = {
  businessId: string; channelConnectionId: string; triggerMessageId: string;
  jobId: string; status: string; generatedAt: number; completedAt: number;
  generatedModel: string | null; outboundProviderId: string | null;
};
export type LiveTestEvidence = {
  customerSend?: Send;
  diagnosticReceive?: Incoming;
  customerDelivery?: Receipt;
  diagnosticSend?: Send;
  customerReceive?: Incoming;
  aiJob?: AiProof;
  aiDelivery?: Receipt;
  diagnosticAiReceive?: Incoming;
};
export type LiveTestResult = {
  state: "running" | "verified" | "expired" | "invalidated";
  outbound: Step; inbound: Step; aiReply: Step;
};

function validSession(session: Session): boolean {
  return session.ready && !!session.accountKey.trim()
    && /^\+[1-9]\d{7,14}$/.test(session.phone)
    && Number.isFinite(Date.parse(session.connectedAt));
}
function sameSession(a: Session, b: Session): boolean {
  return validSession(a) && validSession(b) && a.accountKey === b.accountKey
    && a.phone === b.phone && a.connectedAt === b.connectedAt;
}
export function createLiveTestChallenge(input: {
  businessId: string; channelConnectionId: string; configRevision: number;
  customer: Session; diagnostic: Session; now: number;
}): LiveTestChallenge {
  if (!input.businessId || !input.channelConnectionId || !Number.isFinite(input.now)
    || !Number.isSafeInteger(input.configRevision) || input.configRevision < 0
    || !validSession(input.customer) || !validSession(input.diagnostic)
    || input.customer.accountKey === input.diagnostic.accountKey
    || input.customer.phone === input.diagnostic.phone) {
    throw new Error("LIVE_TEST_INVALID_SESSION");
  }
  return { token: randomBytes(24).toString("hex"), businessId: input.businessId,
    channelConnectionId: input.channelConnectionId, configRevision: input.configRevision,
    customer: {...input.customer}, diagnostic: {...input.diagnostic},
    startedAt: input.now, expiresAt: input.now + LIVE_TEST_TTL_MS };
}

export function liveTestProbeText(challenge: LiveTestChallenge, direction: "outbound" | "inbound"): string {
  return direction === "outbound"
    ? "DRVO readiness check: " + challenge.token
    : "DRVO readiness check: " + challenge.token + "\nمرحبًا، ما الخدمات التي يقدمها هذا النشاط؟";
}

export function evaluateLiveTestEvidence(challenge: LiveTestChallenge, current: {
  now: number; configRevision: number; customer: Session; diagnostic: Session;
}, evidence: LiveTestEvidence): LiveTestResult {
  const empty = { outbound: "waiting", inbound: "waiting", aiReply: "waiting" } as const;
  if (!Number.isFinite(current.now) || current.now < challenge.startedAt
    || current.configRevision !== challenge.configRevision
    || !sameSession(challenge.customer, current.customer)
    || !sameSession(challenge.diagnostic, current.diagnostic)) {
    return { state: "invalidated", ...empty };
  }
  const within = (at: number) => Number.isFinite(at) && at >= challenge.startedAt
    && at < challenge.expiresAt && at <= current.now;
  const sendMatches = (send: Send | undefined, sender: Session, receiver: Session): send is Send =>
    !!send && send.accountKey === sender.accountKey && send.peerPhone === receiver.phone
    && !!send.providerId.trim() && within(send.at);
  const receiveMatches = (incoming: Incoming | undefined, receiver: Session, sender: Session,
    providerId: string, earliest: number): incoming is Incoming =>
    !!incoming && incoming.live && !incoming.fromMe && !incoming.isGroup
    && incoming.accountKey === receiver.accountKey && incoming.peerPhone === sender.phone
    && incoming.providerId === providerId && within(incoming.at) && incoming.at >= earliest;
  const delivered = (receipt: Receipt | undefined, sender: Session, id: string, earliest: number) =>
    !!receipt && receipt.accountKey === sender.accountKey && receipt.providerId === id
    && receipt.status === "DELIVERED" && within(receipt.at) && receipt.at >= earliest;
  const customer = challenge.customer, diagnostic = challenge.diagnostic;
  const a = evidence.customerSend, b = evidence.diagnosticSend;
  const outbound = sendMatches(a, customer, diagnostic)
    && receiveMatches(evidence.diagnosticReceive, diagnostic, customer, a.providerId, a.at)
    && evidence.diagnosticReceive.text === liveTestProbeText(challenge, "outbound")
    && delivered(evidence.customerDelivery, customer, a.providerId, a.at);
  const incoming = evidence.customerReceive;
  const inbound = sendMatches(b, diagnostic, customer)
    && receiveMatches(incoming, customer, diagnostic, b.providerId, b.at)
    && incoming.text === liveTestProbeText(challenge, "inbound")
    && !!incoming.ingestedMessageId?.trim();
  const job = evidence.aiJob;
  const aiReply = inbound && !!incoming && !!job && !!job.jobId.trim()
    && job.businessId === challenge.businessId && job.channelConnectionId === challenge.channelConnectionId
    && job.triggerMessageId === incoming.ingestedMessageId && job.status === "SENT"
    && !!job.generatedModel?.trim() && within(job.generatedAt) && within(job.completedAt)
    && job.generatedAt >= incoming.at && job.completedAt >= job.generatedAt
    && !!job.outboundProviderId?.trim() && job.outboundProviderId !== a?.providerId
    && delivered(evidence.aiDelivery, customer, job.outboundProviderId, job.generatedAt)
    && receiveMatches(evidence.diagnosticAiReceive, diagnostic, customer, job.outboundProviderId, job.generatedAt);
  // Expired attempts cannot become newly successful via late or replayed evidence.
  const state = current.now >= challenge.expiresAt ? "expired" : outbound && inbound && aiReply ? "verified" : "running";
  return { state, outbound: outbound ? "verified" : "waiting",
    inbound: inbound ? "verified" : "waiting", aiReply: aiReply ? "verified" : "waiting" };
}
