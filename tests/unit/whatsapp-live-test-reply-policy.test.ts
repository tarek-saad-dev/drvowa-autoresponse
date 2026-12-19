import { describe,expect,it } from "vitest";
import { createLiveTestChallenge } from "@/modules/channels/live-test-proof";
import { extractLiveTestReplyToken,liveTestReplyEnvelope,matchesClaimedReply,matchLiveTestReply } from "@/modules/channels/live-test-reply-policy";
import type { InboundWhatsAppDto } from "@/modules/messaging/content";
const now=Date.parse("2026-01-01T00:00:00Z");
const customer={accountKey:"c",phone:"+201012345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const diagnostic={accountKey:"d",phone:"+201112345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const challenge=createLiveTestChallenge({businessId:"b",channelConnectionId:"ch",configRevision:1,customer,diagnostic,now});
const claim={challenge,text:"Synthetic reply",claimedAt:now+100,providerId:"wa-reply"};
const text=liveTestReplyEnvelope(challenge.token,claim.text);
const event={accountKey:"d",contactKey:customer.phone.slice(1),providerId:"wa-reply",direction:"INBOUND" as const,content:text,occurredAt:now+200};
const dto:InboundWhatsAppDto={accountKey:"d",externalContactKey:customer.phone.slice(1),providerMessageId:"wa-reply",provider:"baileys",fromMe:false,isGroup:false,upsertType:"notify",messageTimestamp:new Date(now+200).toISOString(),receivedAt:new Date(now+200).toISOString(),content:text};
describe("isolated generated reply",()=>{
 it("matches the exact generated reply and both mirror directions",()=>{
   expect(extractLiveTestReplyToken(text)).toBe(challenge.token);
   expect(matchesClaimedReply(claim,event)).toBe(true);
   expect(matchesClaimedReply(claim,{...event,accountKey:"c",contactKey:diagnostic.phone.slice(1),direction:"OUTBOUND"})).toBe(true);
   expect(matchLiveTestReply(claim,dto,now+300)?.text).toBe(claim.text);
 });
 it("rejects ordinary or modified text, wrong peer and wrong provider ID",()=>{
   for(const change of [{content:"hello"},{content:text+"!"},{accountKey:"wrong"},{contactKey:"201222222222"},{providerId:"wrong"}])
     expect(matchesClaimedReply(claim,{...event,...change})).toBe(false);
 });
 it("never treats history, groups, self or expired receipt as live proof",()=>{
   for(const change of [{upsertType:"append"},{fromMe:true},{isGroup:true},{messageTimestamp:null},{receivedAt:null}])
    expect(matchLiveTestReply(claim,{...dto,...change},now+300)).toBeNull();
   expect(matchLiveTestReply(claim,dto,challenge.expiresAt)).toBeNull();
 });
});
