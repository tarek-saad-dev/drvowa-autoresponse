import { describe, expect, it } from "vitest";
import { createLiveTestChallenge, liveTestProbeText } from "@/modules/channels/live-test-proof";
import { extractLiveTestToken, matchLiveTestProbe } from "@/modules/channels/live-test-probe-policy";
import type { InboundWhatsAppDto } from "@/modules/messaging/content";

const now=Date.parse("2026-01-01T00:00:00Z");
const customer={accountKey:"customer",phone:"+201012345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const diagnostic={accountKey:"diagnostic",phone:"+201112345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const challenge=createLiveTestChallenge({businessId:"b",channelConnectionId:"c",configRevision:1,customer,diagnostic,now});
const dto:InboundWhatsAppDto={accountKey:diagnostic.accountKey,provider:"baileys",providerMessageId:"p",
  externalContactKey:"201012345678@s.whatsapp.net",fromMe:false,isGroup:false,upsertType:"notify",
  messageTimestamp:new Date(now).toISOString(),receivedAt:new Date(now).toISOString(),
  content:{text:liveTestProbeText(challenge,"outbound")}};

describe("isolated live test probe capture",()=>{
  it("recognizes exact synthetic probes in both directions",()=>{
    expect(extractLiveTestToken(dto.content)).toBe(challenge.token);
    expect(matchLiveTestProbe(challenge,dto,now+100)?.direction).toBe("outbound");
    expect(matchLiveTestProbe(challenge,{...dto,accountKey:customer.accountKey,externalContactKey:"201112345678",
      content:liveTestProbeText(challenge,"inbound")},now+100)?.direction).toBe("inbound");
  });
  it("rejects ordinary messages and modified tokens",()=>{
    for(const content of ["hello",liveTestProbeText(challenge,"outbound")+" extra","DRVO readiness check: abc","DRVO readiness check: "+"0".repeat(48)])
      expect(matchLiveTestProbe(challenge,{...dto,content},now+100)).toBeNull();
  });
  it("rejects wrong identity, group, self, historic and expired messages",()=>{
    for(const change of [{accountKey:"other"},{externalContactKey:"201222222222"},{externalContactKey:"201012345678@lid"},
      {fromMe:true},{isGroup:true},{upsertType:"append"},{sourceRemoteJid:"test@g.us"},{sourceIsBroadcast:true}])
      expect(matchLiveTestProbe(challenge,{...dto,...change},now+100)).toBeNull();
    expect(matchLiveTestProbe(challenge,dto,challenge.expiresAt)).toBeNull();
  });
  it("rejects original timestamps outside the challenge or absent timestamps",()=>{
    for(const change of [{messageTimestamp:null},{receivedAt:null},{messageTimestamp:new Date(now-5000).toISOString()},
      {receivedAt:new Date(now+10000).toISOString()}])
      expect(matchLiveTestProbe(challenge,{...dto,...change},now+100)).toBeNull();
  });
  it("does not fabricate the normal ingest or AI job ID",()=>{
    expect(matchLiveTestProbe(challenge,dto,now+100)?.observation.ingestedMessageId).toBeUndefined();
  });
});
