import { describe, expect, it } from "vitest";
import { createLiveTestChallenge, liveTestProbeText } from "@/modules/channels/live-test-proof";
import { identifyClaimedSyntheticProbe, type SyntheticProbeEvent } from "@/modules/channels/live-test-isolation-policy";
const now=Date.parse("2026-01-01T00:00:00Z");
const customer={accountKey:"customer",phone:"+201012345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const diagnostic={accountKey:"diagnostic",phone:"+201112345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const challenge=createLiveTestChallenge({businessId:"b",channelConnectionId:"c",configRevision:1,customer,diagnostic,now});
const e:SyntheticProbeEvent={accountKey:"diagnostic",contactKey:"201012345678@s.whatsapp.net",direction:"INBOUND",
  providerId:"provider-a",content:liveTestProbeText(challenge,"outbound"),occurredAt:now+100};
const input={challenge,outboundClaimedAt:now,inboundClaimedAt:null,event:e};
describe("exact synthetic isolation",()=>{
  it("isolates incoming and outgoing mirror of a claimed probe",()=>{
    expect(identifyClaimedSyntheticProbe(input)).toBe("outbound");
    expect(identifyClaimedSyntheticProbe({...input,event:{...e,accountKey:"customer",contactKey:"201112345678",direction:"OUTBOUND"}})).toBe("outbound");
  });
  it("never suppresses ordinary messages from either peer",()=>{
    expect(identifyClaimedSyntheticProbe({...input,event:{...e,content:"hello"}})).toBeNull();
    expect(identifyClaimedSyntheticProbe({...input,event:{...e,content:"your OTP is 123456"}})).toBeNull();
    expect(identifyClaimedSyntheticProbe({...input,event:{...e,content:e.content+" extra"}})).toBeNull();
  });
  it("requires correct account, peer, claim, direction, nonce and original time",()=>{
    for(const change of [{accountKey:"other"},{contactKey:"201222222222"},{direction:"OUTBOUND" as const},
      {providerId:""},{occurredAt:now-10000},{occurredAt:challenge.expiresAt},{content:liveTestProbeText(challenge,"inbound")}])
      expect(identifyClaimedSyntheticProbe({...input,event:{...e,...change}})).toBeNull();
    expect(identifyClaimedSyntheticProbe({...input,outboundClaimedAt:null})).toBeNull();
  });
});
