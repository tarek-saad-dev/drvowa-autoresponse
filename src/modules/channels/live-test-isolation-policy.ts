import { derivePhoneNormalized } from "@/modules/messaging/content";
import { liveTestProbeText, type LiveTestChallenge } from "./live-test-proof";

export type SyntheticProbeEvent = {
  accountKey: string;
  contactKey: string;
  providerId: string;
  direction: "INBOUND" | "OUTBOUND";
  content: string | null;
  occurredAt: number;
};

/**
 * Isolation is distinct from proof: old or invalidated tests remain synthetic,
 * but only active trusted live callbacks can produce readiness evidence.
 * Never block a peer, a chat, or a phone number globally.
 */
export function identifyClaimedSyntheticProbe(input: {
  challenge: LiveTestChallenge;
  outboundClaimedAt: number | null;
  inboundClaimedAt: number | null;
  event: SyntheticProbeEvent;
}): "outbound" | "inbound" | null {
  const {challenge:c,event:e}=input;
  const peer=derivePhoneNormalized(e.contactKey);
  if(!peer || !e.providerId.trim() || !Number.isFinite(e.occurredAt))return null;
  for(const direction of ["outbound","inbound"] as const){
    const claimedAt=direction==="outbound"?input.outboundClaimedAt:input.inboundClaimedAt;
    if(claimedAt===null || e.occurredAt<Math.floor(claimedAt/1000)*1000
      || e.occurredAt>=c.expiresAt || e.content!==liveTestProbeText(c,direction))continue;
    const sender=direction==="outbound"?c.customer:c.diagnostic;
    const receiver=direction==="outbound"?c.diagnostic:c.customer;
    const expectedAccount=e.direction==="OUTBOUND"?sender:receiver;
    const expectedPeer=e.direction==="OUTBOUND"?receiver:sender;
    if(e.accountKey===expectedAccount.accountKey && "+"+peer===expectedPeer.phone)return direction;
  }
  return null;
}
