import { describe, expect, it } from "vitest";
import { createLiveTestChallenge, liveTestProbeText, type LiveTestEvidence } from "@/modules/channels/live-test-proof";
import { canGenerateLiveTestReply, LIVE_TEST_AI_QUESTION } from "@/modules/ai/live-test-generation-policy";
const now=Date.parse("2026-01-01T00:00:00Z");
const customer={accountKey:"c",phone:"+201012345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const diagnostic={accountKey:"d",phone:"+201112345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const c=createLiveTestChallenge({businessId:"b",channelConnectionId:"ch",configRevision:1,customer,diagnostic,now});
const e:LiveTestEvidence={diagnosticSend:{accountKey:"d",peerPhone:customer.phone,providerId:"p",at:now+100},
 customerReceive:{accountKey:"c",peerPhone:diagnostic.phone,providerId:"p",at:now+200,live:true,fromMe:false,isGroup:false,text:liveTestProbeText(c,"inbound")}};
describe("isolated AI generation gate",()=>{
 it("requires a matching actual live inbound",()=>{expect(canGenerateLiveTestReply(c,e,now+300)).toBe(true);expect(canGenerateLiveTestReply(c,{},now+300)).toBe(false);});
 it("rejects forged identity, provider ID, non-live traffic and expiry",()=>{
   for(const change of [{providerId:"x"},{accountKey:"x"},{peerPhone:customer.phone},{live:false},{fromMe:true},{isGroup:true},{text:"hello"}])
    expect(canGenerateLiveTestReply(c,{...e,customerReceive:{...e.customerReceive!,...change}},now+300)).toBe(false);
   expect(canGenerateLiveTestReply(c,e,c.expiresAt)).toBe(false);
 });
 it("does not include the diagnostic nonce in the model question",()=>{expect(liveTestProbeText(c,"inbound").endsWith(LIVE_TEST_AI_QUESTION)).toBe(true);expect(LIVE_TEST_AI_QUESTION).not.toContain(c.token);});
});
