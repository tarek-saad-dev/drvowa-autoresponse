import {reserveLiveTestReplayMarkers,isKnownLiveTestReplay} from "@/modules/channels/live-test-replay-marker";
import {randomUUID} from "node:crypto";
import {afterAll,describe,expect,it} from "vitest";
import {closePool,query,sql} from "@/lib/db";
import {getLiveTestConfig,updateLiveTestConfig,setLiveTestEnabled} from "@/modules/channels/live-test-config";
import {createLiveTestChallenge,evaluateLiveTestEvidence,liveTestProbeText,type LiveTestEvidence} from "@/modules/channels/live-test-proof";
import {createLiveTestAttempt,getLiveTestAttempt,getLiveTestAttemptByPublicId,claimLiveTestSend,saveLiveTestEvidence,findActiveLiveTestAttempt,pruneExpiredLiveTestAttempts} from "@/modules/channels/live-test-attempt-repository";
import {claimNextLiveTestGeneration,finishLiveTestGeneration} from "@/modules/ai/live-test-generation-repository";
import {claimLiveTestReply,recordLiveTestReplySent} from "@/modules/channels/live-test-reply-repository";
import {liveTestReplyEnvelope} from "@/modules/channels/live-test-reply-policy";
import {ingestWhatsAppInbound} from "@/modules/messaging/service";
import {ingestWhatsAppSync} from "@/modules/messaging/whatsapp-sync-service";
import {recordRuntimeReceipts} from "@/modules/reliability/service";
import type {InboundWhatsAppDto} from "@/modules/messaging/content";

// This suite mutates only the disposable local SQL container in billing CI.
const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="billing_test_ci"&&process.env.DB_SERVER==="localhost"&&process.env.CI==="true";
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const str=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
const customerBiz=randomUUID(),diagBiz=randomUUID(),customerChannel=randomUUID(),diagChannel=randomUUID();
const customer={accountKey:"lt-"+randomUUID(),phone:"+201012345678",connectedAt:new Date(Date.now()-60_000).toISOString(),ready:true};
const diagnostic={accountKey:"lt-"+randomUUID(),phone:"+201112345678",connectedAt:new Date(Date.now()-60_000).toISOString(),ready:true};
const admin=randomUUID();
async function seed(businessId:string,channelId:string,accountKey:string){
 await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
 VALUES(@business,N'Live test synthetic',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
 INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
 VALUES(@channel,@business,N'WHATSAPP',N'BAILEYS',@account,N'ACTIVE',1);`,
 [uuid("business",businessId),uuid("channel",channelId),str("slug","lt-"+businessId),str("account",accountKey)]);
}
function dto(accountKey:string,peer:string,providerMessageId:string,text:string):InboundWhatsAppDto{
 const time=new Date().toISOString();
 return {accountKey,provider:"baileys",providerMessageId,externalContactKey:peer.slice(1)+"@s.whatsapp.net",
 fromMe:false,isGroup:false,upsertType:"notify",messageTimestamp:time,receivedAt:time,content:{text}};
}
describe.runIf(isolated)("WhatsApp live readiness: real SQL, simulated transport only",()=>{
 afterAll(async()=>{await closePool();});
 it("persists one fenced attempt, isolates real ingest and mirror paths, proves three stages, and disables atomically",async()=>{
  await seed(customerBiz,customerChannel,customer.accountKey);await seed(diagBiz,diagChannel,diagnostic.accountKey);
  const initial=await getLiveTestConfig();expect(initial.enabled).toBe(false);
  let config=await updateLiveTestConfig({phone:diagnostic.phone,revision:initial.revision,userId:admin});
  config=await setLiveTestEnabled({enabled:true,channelConnectionId:diagChannel,revision:config.revision,userId:admin});
  try{
   const c=createLiveTestChallenge({businessId:customerBiz,channelConnectionId:customerChannel,configRevision:config.revision,customer,diagnostic,now:Date.now()});
   const first=await createLiveTestAttempt(c);
   expect(first.publicId).not.toBe(c.token);
   expect(await getLiveTestAttemptByPublicId(diagBiz,first.publicId)).toBeNull();
   await expect(createLiveTestAttempt(c)).rejects.toThrow();
   const claims=await Promise.all([claimLiveTestSend(first,"outbound"),claimLiveTestSend(first,"outbound")]);
   expect(claims.filter(Boolean)).toHaveLength(1);
   const out=claims.find(Boolean)!;
   const outId="lt-"+randomUUID(),inId="lt-"+randomUUID(),replyId="lt-"+randomUUID();
   expect(await reserveLiveTestReplayMarkers({challenge:c,sender:"customer",text:liveTestProbeText(c,"outbound"),claimedAt:out.outboundClaimedAt!})).toBe(true);
   const outDto=dto(diagnostic.accountKey,customer.phone,outId,liveTestProbeText(c,"outbound"));
   expect(await ingestWhatsAppInbound(outDto)).toEqual({outcome:"ignored",reason:"synthetic_live_test"});
   expect(await ingestWhatsAppInbound(outDto)).toEqual({outcome:"ignored",reason:"synthetic_live_test"});
   let current=(await getLiveTestAttempt(customerBiz,c.token))!;
   expect(current.evidence.diagnosticReceive?.providerId).toBe(outId);
   expect(await saveLiveTestEvidence(out,{})).toBe(false);
   expect(await saveLiveTestEvidence(current,{...current.evidence,customerSend:{accountKey:customer.accountKey,peerPhone:diagnostic.phone,providerId:outId,at:out.outboundClaimedAt!},
     customerDelivery:{accountKey:customer.accountKey,providerId:outId,status:"DELIVERED",at:Date.now()}})).toBe(true);
   current=(await getLiveTestAttempt(customerBiz,c.token))!;
   const incoming=(await claimLiveTestSend(current,"inbound"))!;
   expect(incoming).not.toBeNull();
   expect(await reserveLiveTestReplayMarkers({challenge:c,sender:"diagnostic",text:liveTestProbeText(c,"inbound"),claimedAt:incoming.inboundClaimedAt!})).toBe(true);
   const inDto=dto(customer.accountKey,diagnostic.phone,inId,liveTestProbeText(c,"inbound"));
   expect(await ingestWhatsAppInbound(inDto)).toEqual({outcome:"ignored",reason:"synthetic_live_test"});
   current=(await getLiveTestAttempt(customerBiz,c.token))!;
   expect(current.evidence.customerReceive?.ingestedMessageId).toBeTruthy();
   expect(await saveLiveTestEvidence(current,{...current.evidence,diagnosticSend:{accountKey:diagnostic.accountKey,peerPhone:customer.phone,providerId:inId,at:incoming.inboundClaimedAt!}})).toBe(true);
   const jobs=await Promise.all([claimNextLiveTestGeneration(),claimNextLiveTestGeneration()]);
   expect(jobs.filter(Boolean)).toHaveLength(1);
   const job=jobs.find(Boolean)!;
   expect(job.challenge.token).toBe(c.token);
   const text="Synthetic CI answer";
   expect(await finishLiveTestGeneration(job,{status:"GENERATED",text,model:"synthetic-ci",agentId:randomUUID(),enabledAt:new Date(c.startedAt-1000)})).toBe(true);
   const replies=await Promise.all([claimLiveTestReply(customerBiz,c.token,job.jobId),claimLiveTestReply(customerBiz,c.token,job.jobId)]);
   expect(replies.filter(Boolean)).toHaveLength(1);
   const claim=replies.find(Boolean)!;
   expect(await reserveLiveTestReplayMarkers({challenge:c,sender:"customer",text:liveTestReplyEnvelope(c.token,text),claimedAt:claim.claimedAt})).toBe(true);
   const replyDto=dto(diagnostic.accountKey,customer.phone,replyId,liveTestReplyEnvelope(c.token,text));
   expect(await ingestWhatsAppInbound(replyDto)).toEqual({outcome:"ignored",reason:"synthetic_live_test"});
   expect(await recordLiveTestReplySent(claim,replyId)).toBe(true);
   current=(await getLiveTestAttempt(customerBiz,c.token))!;
   const proof=(evidence:LiveTestEvidence)=>evaluateLiveTestEvidence(c,{now:Date.now(),configRevision:config.revision,customer,diagnostic},evidence);
   expect(proof(current.evidence).aiReply).toBe("waiting");
   expect(await saveLiveTestEvidence(current,{...current.evidence,aiDelivery:{accountKey:customer.accountKey,providerId:replyId,status:"DELIVERED",at:Date.now()}})).toBe(true);
   current=(await getLiveTestAttempt(customerBiz,c.token))!;
   expect(proof(current.evidence)).toEqual({state:"verified",outbound:"verified",inbound:"verified",aiReply:"verified"});
   // History copies are not allowed to create an inbox message.
   const sync=await ingestWhatsAppSync({accountKey:diagnostic.accountKey,events:[{kind:"message",direction:"INBOUND",historical:true,
    contactKey:replyDto.externalContactKey,providerMessageId:replyId,occurredAt:String(replyDto.messageTimestamp),contentType:"TEXT",text:liveTestReplyEnvelope(c.token,text)}]});
   expect(sync.messages).toBe(0);
   await recordRuntimeReceipts({accountKey:diagnostic.accountKey,records:[{providerMessageId:replyId,capturedAt:String(replyDto.receivedAt),status:"DELIVERED"}]});
   const rows=await query<{messages:number;contacts:number;conversations:number;aiJobs:number;synthetic:number;delivered:number}>(`SELECT
    (SELECT COUNT(*) FROM dbo.TblMessage WHERE BusinessID IN(@a,@b)) AS messages,
    (SELECT COUNT(*) FROM dbo.TblContact WHERE BusinessID IN(@a,@b)) AS contacts,
    (SELECT COUNT(*) FROM dbo.TblConversation WHERE BusinessID IN(@a,@b)) AS conversations,
    (SELECT COUNT(*) FROM dbo.TblAiReplyJob WHERE BusinessID IN(@a,@b)) AS aiJobs,
    (SELECT COUNT(*) FROM dbo.TblRuntimeInboundReceipt WHERE BusinessID IN(@a,@b) AND IsLiveTest=1) AS synthetic,
    (SELECT COUNT(*) FROM dbo.TblRuntimeInboundReceipt WHERE BusinessID IN(@a,@b) AND IsLiveTest=1 AND DeliveryStatus=N'DELIVERED') AS delivered`,[uuid("a",customerBiz),uuid("b",diagBiz)]);
   expect(rows.recordset[0]).toEqual({messages:0,contacts:0,conversations:0,aiJobs:0,synthetic:3,delivered:1});
   // A real message from the same peer must never be filtered by phone alone.
   const ordinary=await ingestWhatsAppSync({accountKey:diagnostic.accountKey,events:[{kind:"message",direction:"INBOUND",historical:false,contactKey:replyDto.externalContactKey,providerMessageId:"lt-"+randomUUID(),occurredAt:new Date().toISOString(),contentType:"TEXT",text:"Ordinary customer message"}]});
   expect(ordinary.messages).toBe(1);
   config=await updateLiveTestConfig({phone:diagnostic.phone,revision:config.revision,userId:admin});
   expect(config.enabled).toBe(false);
   expect(await findActiveLiveTestAttempt(c.token)).toBeNull();
   expect(await saveLiveTestEvidence(current,{})).toBe(false);
   expect(await pruneExpiredLiveTestAttempts()).toBe(0);
   // Simulate expiry only inside the disposable database. Receipt identity remains.
   await query("UPDATE dbo.TblWhatsAppLiveTestAttempt SET CreatedAtUtc=DATEADD(day,-8,CreatedAtUtc),ExpiresAtUtc=DATEADD(day,-8,ExpiresAtUtc) WHERE PublicID=@id",[uuid("id",first.publicId)]);
   expect(await pruneExpiredLiveTestAttempts()).toBe(1);
   expect(await getLiveTestAttempt(customerBiz,c.token)).toBeNull();
   const replay=await ingestWhatsAppSync({accountKey:diagnostic.accountKey,events:[{kind:"message",direction:"INBOUND",historical:true,
     contactKey:replyDto.externalContactKey,providerMessageId:replyId,occurredAt:String(replyDto.messageTimestamp),contentType:"TEXT",text:liveTestReplyEnvelope(c.token,text)}]});
   expect(replay.messages).toBe(0);
   const oldOutgoing={accountKey:customer.accountKey,contactKey:diagnostic.phone.slice(1),providerId:replyId,direction:"OUTBOUND" as const,content:liveTestReplyEnvelope(c.token,text),occurredAt:claim.claimedAt};
   expect(await isKnownLiveTestReplay(oldOutgoing)).toBe(true);
   expect(await isKnownLiveTestReplay({...oldOutgoing,accountKey:"unrelated"})).toBe(false);
   expect(await isKnownLiveTestReplay({...oldOutgoing,content:oldOutgoing.content+" changed"})).toBe(false);
   expect(await isKnownLiveTestReplay({...oldOutgoing,occurredAt:c.expiresAt})).toBe(false);
   const outgoingReplay=await ingestWhatsAppSync({accountKey:customer.accountKey,events:[{kind:"message",direction:"OUTBOUND",historical:true,
    contactKey:oldOutgoing.contactKey,providerMessageId:replyId,occurredAt:new Date(claim.claimedAt).toISOString(),contentType:"TEXT",text:oldOutgoing.content}]});
   expect(outgoingReplay.messages).toBe(0);
  }finally{
   const latest=await getLiveTestConfig();
   await updateLiveTestConfig({phone:initial.phone,revision:latest.revision,userId:admin});
  }
 },60_000);
});
