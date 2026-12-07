import { derivePhoneNormalized, normalizeInboundContent, parseOptionalUtc, type InboundWhatsAppDto } from "@/modules/messaging/content";
import { classifyBlockedWhatsAppSource } from "@/modules/messaging/whatsapp-source-guard";
import type { LiveTestChallenge, LiveTestEvidence } from "./live-test-proof";
import type { SyntheticProbeEvent } from "./live-test-isolation-policy";

export function liveTestReplyEnvelope(token:string,text:string):string {
  return "DRVO readiness reply: "+token+"\n"+text;
}
export function extractLiveTestReplyToken(content:unknown):string|null{
  const text=normalizeInboundContent(content).textContent??"";
  return /^DRVO readiness reply: ([a-f0-9]{48})\n[\s\S]{1,1200}$/.exec(text)?.[1]??null;
}
export type DiagnosticReplyClaim={challenge:LiveTestChallenge; text:string; claimedAt:number; providerId:string|null};
export function matchesClaimedReply(claim:DiagnosticReplyClaim,e:SyntheticProbeEvent):boolean{
  const c=claim.challenge;
  const account=e.direction==="OUTBOUND"?c.customer:c.diagnostic;
  const peer=e.direction==="OUTBOUND"?c.diagnostic:c.customer;
  return e.accountKey===account.accountKey && derivePhoneNormalized(e.contactKey)===peer.phone.slice(1)
    && !!e.providerId.trim() && (!claim.providerId || claim.providerId===e.providerId)
    && Number.isFinite(e.occurredAt) && e.occurredAt>=Math.floor(claim.claimedAt/1000)*1000
    && e.occurredAt<c.expiresAt && e.content===liveTestReplyEnvelope(c.token,claim.text);
}
export function matchLiveTestReply(claim:DiagnosticReplyClaim,dto:InboundWhatsAppDto,now:number):NonNullable<LiveTestEvidence["diagnosticAiReceive"]>|null{
  const occurredAt=parseOptionalUtc(dto.messageTimestamp)?.getTime();
  const receivedAt=parseOptionalUtc(dto.receivedAt)?.getTime();
  const text=normalizeInboundContent(dto.content).textContent;
  if(!Number.isFinite(now)||now>=claim.challenge.expiresAt||now<claim.claimedAt||dto.fromMe||dto.isGroup
    ||dto.upsertType.toLowerCase()!=="notify"||classifyBlockedWhatsAppSource(dto)
    ||occurredAt===undefined||receivedAt===undefined||receivedAt<Math.floor(claim.claimedAt/1000)*1000
    ||receivedAt>=claim.challenge.expiresAt||receivedAt>now+1000||occurredAt>now+1000
    ||!matchesClaimedReply(claim,{accountKey:dto.accountKey,contactKey:dto.externalContactKey,providerId:dto.providerMessageId,
      direction:"INBOUND",content:text,occurredAt}))return null;
  return {accountKey:dto.accountKey,peerPhone:claim.challenge.customer.phone,providerId:dto.providerMessageId,
    text:claim.text,at:now,live:true,fromMe:false,isGroup:false};
}
