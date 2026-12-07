import { describe, expect, it } from "vitest";
import { createLiveTestChallenge, evaluateLiveTestEvidence, liveTestProbeText, LIVE_TEST_TTL_MS, type LiveTestEvidence } from "@/modules/channels/live-test-proof";
const now = Date.parse("2026-01-01T00:00:00Z");
const customer = {accountKey:"customer",phone:"+201012345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const diagnostic = {accountKey:"diagnostic",phone:"+201112345678",connectedAt:new Date(now-1000).toISOString(),ready:true};
const challenge = createLiveTestChallenge({businessId:"business",channelConnectionId:"connection",configRevision:2,customer,diagnostic,now});
const current = {now:now+8000,configRevision:2,customer,diagnostic};
const complete: LiveTestEvidence = {
  customerSend:{accountKey:"customer",peerPhone:diagnostic.phone,providerId:"a",at:now+100},
  customerDelivery:{accountKey:"customer",providerId:"a",status:"DELIVERED",at:now+500},
  diagnosticReceive:{accountKey:"diagnostic",peerPhone:customer.phone,providerId:"a",at:now+400,live:true,fromMe:false,isGroup:false,text:liveTestProbeText(challenge,"outbound")},
  diagnosticSend:{accountKey:"diagnostic",peerPhone:customer.phone,providerId:"b",at:now+1000},
  customerReceive:{accountKey:"customer",peerPhone:diagnostic.phone,providerId:"b",at:now+1500,live:true,fromMe:false,isGroup:false,text:liveTestProbeText(challenge,"inbound"),ingestedMessageId:"message-b"},
  aiJob:{businessId:"business",channelConnectionId:"connection",triggerMessageId:"message-b",jobId:"job",status:"SENT",generatedAt:now+2000,completedAt:now+3000,generatedModel:"model",outboundProviderId:"c"},
  aiDelivery:{accountKey:"customer",providerId:"c",status:"DELIVERED",at:now+3500},
  diagnosticAiReceive:{accountKey:"diagnostic",peerPhone:customer.phone,providerId:"c",at:now+3400,live:true,fromMe:false,isGroup:false,text:"Synthetic answer"},
};
const evaluate = (evidence: LiveTestEvidence = complete) => evaluateLiveTestEvidence(challenge,current,evidence);
describe("live WhatsApp proof", () => {
  it("requires all three independently verified stages",()=>{
    expect(evaluate()).toEqual({state:"verified",outbound:"verified",inbound:"verified",aiReply:"verified"});
    expect(evaluate({})).toEqual({state:"running",outbound:"waiting",inbound:"waiting",aiReply:"waiting"});
  });
  it("does not treat a send result or server acceptance as delivery",()=>{
    expect(evaluate({customerSend:complete.customerSend}).outbound).toBe("waiting");
    expect(evaluate({...complete,customerDelivery:{...complete.customerDelivery!,status:"UNCONFIRMED"}}).state).toBe("running");
  });
  it("rejects wrong receipt, nonce, peer or historical inbound",()=>{
    expect(evaluate({...complete,customerDelivery:{...complete.customerDelivery!,providerId:"other"}}).outbound).toBe("waiting");
    expect(evaluate({...complete,diagnosticReceive:{...complete.diagnosticReceive!,text:"old"}}).outbound).toBe("waiting");
    expect(evaluate({...complete,diagnosticReceive:{...complete.diagnosticReceive!,peerPhone:"+201222222222"}}).outbound).toBe("waiting");
    for (const change of [{live:false},{fromMe:true},{isGroup:true}])
      expect(evaluate({...complete,customerReceive:{...complete.customerReceive!,...change}}).inbound).toBe("waiting");
  });
  it("requires actual persisted inbound and exact tenant/trigger/job",()=>{
    expect(evaluate({...complete,customerReceive:{...complete.customerReceive!,ingestedMessageId:null}}).inbound).toBe("waiting");
    for(const change of [{businessId:"other"},{channelConnectionId:"other"},{triggerMessageId:"other"},{status:"FAILED"},{generatedModel:null}])
      expect(evaluate({...complete,aiJob:{...complete.aiJob!,...change}}).aiReply).toBe("waiting");
  });
  it("requires actual receipt of the AI reply, not just job SENT",()=>{
    expect(evaluate({...complete,diagnosticAiReceive:undefined}).aiReply).toBe("waiting");
    expect(evaluate({...complete,diagnosticAiReceive:{...complete.diagnosticAiReceive!,providerId:"a"}}).aiReply).toBe("waiting");
    expect(evaluate({...complete,aiDelivery:{...complete.aiDelivery!,status:"UNKNOWN"}}).aiReply).toBe("waiting");
  });
  it("invalidates on config or session change",()=>{
    expect(evaluateLiveTestEvidence(challenge,{...current,configRevision:3},complete).state).toBe("invalidated");
    expect(evaluateLiveTestEvidence(challenge,{...current,customer:{...customer,ready:false}},complete).state).toBe("invalidated");
    expect(evaluateLiveTestEvidence(challenge,{...current,diagnostic:{...diagnostic,connectedAt:new Date(now+1).toISOString()}},complete).state).toBe("invalidated");
  });
  it("rejects expired, future and pre-challenge observations",()=>{
    expect(evaluateLiveTestEvidence(challenge,{...current,now:now+LIVE_TEST_TTL_MS},complete).state).toBe("expired");
    expect(evaluate({...complete,customerDelivery:{...complete.customerDelivery!,at:now-1}}).outbound).toBe("waiting");
    expect(evaluate({...complete,aiDelivery:{...complete.aiDelivery!,at:current.now+1}}).aiReply).toBe("waiting");
  });
  it("rejects self-tests and creates distinct unpredictable tokens",()=>{
    expect(()=>createLiveTestChallenge({businessId:"b",channelConnectionId:"c",configRevision:1,customer,diagnostic:{...diagnostic,phone:customer.phone},now})).toThrow();
    expect(createLiveTestChallenge({businessId:"b",channelConnectionId:"c",configRevision:1,customer,diagnostic,now}).token).not.toBe(challenge.token);
  });
});
