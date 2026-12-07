import type { InboundWhatsAppDto } from "@/modules/messaging/content";
import { extractLiveTestToken, matchLiveTestProbe } from "./live-test-probe-policy";
import { findActiveLiveTestAttempt, saveLiveTestEvidence } from "./live-test-attempt-repository";

/**
 * Internal adapter for authenticated live runtime DTOs. Not yet registered
 * in the normal inbound route: mirror/receipt isolation must be completed first.
 * Capture synthetic text only, never actual customer conversation content.
 */
export async function captureLiveTestProbe(dto:InboundWhatsAppDto):Promise<"unmatched"|"captured"|"duplicate">{
  const token=extractLiveTestToken(dto.content);
  if(!token)return "unmatched";
  for(let tries=0;tries<3;tries++){
    const attempt=await findActiveLiveTestAttempt(token);
    if(!attempt)return "unmatched";
    const matched=matchLiveTestProbe(attempt.challenge,dto,Date.now());
    if(!matched)return "unmatched";
    const claimedAt=matched.direction==="outbound"?attempt.outboundClaimedAt:attempt.inboundClaimedAt;
    if(claimedAt===null || matched.observation.at<claimedAt)return "unmatched";
    const key=matched.direction==="outbound"?"diagnosticReceive":"customerReceive";
    const prior=attempt.evidence[key];
    if(prior)return prior.providerId===matched.observation.providerId?"duplicate":"unmatched";
    if(await saveLiveTestEvidence(attempt,{...attempt.evidence,[key]:matched.observation}))return "captured";
  }
  throw new Error("LIVE_TEST_CAPTURE_CONFLICT");
}
