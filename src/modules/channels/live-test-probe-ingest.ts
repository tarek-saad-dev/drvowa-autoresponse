import { isKnownLiveTestReplay } from "./live-test-replay-marker";
import { randomUUID } from "node:crypto";
import { normalizeInboundContent, parseOptionalUtc, type InboundWhatsAppDto } from "@/modules/messaging/content";
import { extractLiveTestToken, matchLiveTestProbe } from "./live-test-probe-policy";
import { identifyClaimedSyntheticProbe, type SyntheticProbeEvent } from "./live-test-isolation-policy";
import { extractLiveTestReplyToken, matchesClaimedReply, matchLiveTestReply } from "./live-test-reply-policy";
import { findRetainedLiveTestReply } from "./live-test-reply-repository";
import { findActiveLiveTestAttempt, findRetainedLiveTestAttempt, saveLiveTestEvidence } from "./live-test-attempt-repository";

/** Only exact, previously claimed probe messages can be isolated from ordinary traffic. */
export async function isIsolatedLiveTestMirror(event:SyntheticProbeEvent):Promise<boolean>{
  const replyToken=extractLiveTestReplyToken(event.content);
  if(replyToken){
    const claim=await findRetainedLiveTestReply(replyToken);
    return (!!claim && matchesClaimedReply(claim,event)) || await isKnownLiveTestReplay(event);
  }
  const token=extractLiveTestToken(event.content);
  if(!token)return false;
  const attempt=await findRetainedLiveTestAttempt(token);
  return (!!attempt && !!identifyClaimedSyntheticProbe({...attempt,event})) || await isKnownLiveTestReplay(event);
}

/**
 * Called only after trusted runtime authentication, source validation, tenant
 * mapping, privacy checks and workspace reset checks. Never enters normal AI
 * or CRM processing for a claimed synthetic probe. Mirror events are not proof.
 */
export async function captureLiveTestProbe(dto:InboundWhatsAppDto):Promise<"unmatched"|"captured"|"duplicate"|"isolated">{
  const text=normalizeInboundContent(dto.content).textContent;
  const replyToken=extractLiveTestReplyToken(text);
  if(replyToken){
    const claim=await findRetainedLiveTestReply(replyToken);
    const occurredAt=parseOptionalUtc(dto.messageTimestamp)?.getTime();
    if(occurredAt===undefined)return "unmatched";
    const event:SyntheticProbeEvent={accountKey:dto.accountKey,contactKey:dto.externalContactKey,providerId:dto.providerMessageId,direction:"INBOUND",content:text,occurredAt};
    if(!claim||!matchesClaimedReply(claim,event))return await isKnownLiveTestReplay(event)?"isolated":"unmatched";
    for(let i=0;i<3;i++){
      const attempt=await findActiveLiveTestAttempt(replyToken);
      const observation=matchLiveTestReply(claim,dto,Date.now());
      if(!attempt||!observation)return "isolated";
      const prior=attempt.evidence.diagnosticAiReceive;
      const sentId=attempt.evidence.aiJob?.outboundProviderId;
      if(sentId&&sentId!==observation.providerId)return "isolated";
      if(prior?.providerId===observation.providerId)return "duplicate";
      if(prior&&!sentId)return "isolated";
      if(await saveLiveTestEvidence(attempt,{...attempt.evidence,diagnosticAiReceive:observation}))return "captured";
    }
    throw new Error("LIVE_TEST_REPLY_CAPTURE_CONFLICT");
  }
  const token=extractLiveTestToken(text);
  if(!token)return "unmatched";
  const occurredAt=parseOptionalUtc(dto.messageTimestamp ?? dto.receivedAt)?.getTime();
  if(occurredAt===undefined)return "unmatched";
  const event:SyntheticProbeEvent={accountKey:dto.accountKey,contactKey:dto.externalContactKey,
    providerId:dto.providerMessageId,direction:"INBOUND",content:text,occurredAt};
  const retained=await findRetainedLiveTestAttempt(token);
  if(!retained || !identifyClaimedSyntheticProbe({...retained,event}))return await isKnownLiveTestReplay(event)?"isolated":"unmatched";
  for(let tries=0;tries<3;tries++){
    const attempt=await findActiveLiveTestAttempt(token);
    if(!attempt)return "isolated";
    const matched=matchLiveTestProbe(attempt.challenge,dto,Date.now());
    if(!matched)return "isolated";
    const claimedAt=matched.direction==="outbound"?attempt.outboundClaimedAt:attempt.inboundClaimedAt;
    if(claimedAt===null || matched.observation.at<claimedAt)return "isolated";
    const key=matched.direction==="outbound"?"diagnosticReceive":"customerReceive";
    const send=matched.direction==="outbound"?attempt.evidence.customerSend:attempt.evidence.diagnosticSend;
    if(send && send.providerId!==matched.observation.providerId)return "isolated";
    const prior=attempt.evidence[key];
    if(prior?.providerId===matched.observation.providerId)return "duplicate";
    // Only replace an early observation if the actual send ID now proves it.
    if(prior && (!send || send.providerId!==matched.observation.providerId))return "isolated";
    const observation=matched.direction==="inbound"?{...matched.observation,ingestedMessageId:randomUUID()}:matched.observation;
    if(await saveLiveTestEvidence(attempt,{...attempt.evidence,[key]:observation}))return "captured";
  }
  throw new Error("LIVE_TEST_CAPTURE_CONFLICT");
}
