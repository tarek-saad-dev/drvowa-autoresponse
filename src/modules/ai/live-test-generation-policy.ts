import { liveTestProbeText, type LiveTestChallenge, type LiveTestEvidence } from "@/modules/channels/live-test-proof";
export const LIVE_TEST_AI_QUESTION="مرحبًا، ما الخدمات التي يقدمها هذا النشاط؟";

/** Only actual matched diagnostic inbound may request an AI generation. */
export function canGenerateLiveTestReply(c:LiveTestChallenge,e:LiveTestEvidence,now:number):boolean{
  const incoming=e.customerReceive,send=e.diagnosticSend;
  return !!incoming && !!send && Number.isFinite(now) && now>=c.startedAt && now<c.expiresAt
    && incoming.live && !incoming.fromMe && !incoming.isGroup
    && incoming.accountKey===c.customer.accountKey && incoming.peerPhone===c.diagnostic.phone
    && send.accountKey===c.diagnostic.accountKey && send.peerPhone===c.customer.phone
    && !!send.providerId.trim() && incoming.providerId===send.providerId
    && send.at>=c.startedAt && incoming.at>=send.at && incoming.at<=now
    && incoming.text===liveTestProbeText(c,"inbound");
}
