import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
import { closePool,query,sql } from "@/lib/db";
import type { Integration } from "@/types/domain";
import { createIsolatedV2Draft, isMessageConfirmationV2Available } from "@/modules/otp/message-confirmation-v2";
import { createIsolatedV2HttpDraft } from "@/modules/otp/message-confirmation-v2-http";
import { hashIntegrationApiKey } from "@/lib/security/integration-secrets";
import { collectLiveConfirmationEvidence } from "@/modules/otp/message-confirmation-policy";

const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="cut_club_message_test_ci"&&process.env.DB_SERVER==="localhost";
const fixture=()=>({tenantId:randomUUID(),businessId:randomUUID(),integrationId:randomUUID(),channelId:randomUUID(),accountKey:"synthetic-"+randomUUID(),destinationPhone:"201012345678"});
const a=fixture(),b=fixture();
const key=(f:ReturnType<typeof fixture>)=>"synthetic-provider-auth-"+f.integrationId;
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const txt=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
const asIntegration=(f:ReturnType<typeof fixture>):Integration=>({integrationId:f.integrationId,businessId:f.businessId,type:"DRVO_ERP",status:"ACTIVE",externalReference:null,configJson:null,createdAtUtc:new Date(),updatedAtUtc:new Date()});
async function seed(f:ReturnType<typeof fixture>){
  await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
    VALUES(@businessId,N'Synthetic confirmation v2',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
    INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status,InboundApiKeyHash) VALUES(@integrationId,@businessId,N'DRVO_ERP',N'ACTIVE',@keyHash);
    INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
    VALUES(@channelId,@businessId,N'WHATSAPP',N'BAILEYS',@accountKey,N'ACTIVE',1);`,
    [uuid("businessId",f.businessId),uuid("integrationId",f.integrationId),uuid("channelId",f.channelId),txt("slug","confirm-v2-"+f.businessId),txt("accountKey",f.accountKey),txt("keyHash",hashIntegrationApiKey(key(f)))]);
}
function event(message:string,phone:string,providerMessageId=randomUUID(),f=a){
  return {accountKey:f.accountKey,provider:"baileys" as const,providerMessageId,externalContactKey:phone+"@s.whatsapp.net",
    sourceRemoteJid:phone+"@s.whatsapp.net",sourceIsBroadcast:false,fromMe:false,isGroup:false,upsertType:"notify",
    messageTimestamp:new Date().toISOString(),receivedAt:new Date().toISOString(),content:message};
}
const channel=(f=a)=>({businessId:f.businessId,channelConnectionId:f.channelId,accountKey:f.accountKey});
const startInput=(phone:string)=>({integration:asIntegration(a),tenantId:a.tenantId,requestId:randomUUID(),phone,purpose:"LOGIN" as const});

it("v2 is hard OFF and the synthetic factory is not a runtime activation switch",()=>{
  expect(isMessageConfirmationV2Available()).toBe(false);
  if(!isolated)expect(()=>createIsolatedV2Draft(a)).toThrow();
});

describe.runIf(isolated)("versioned provider receipt — isolated SQL only",()=>{
  let service:ReturnType<typeof createIsolatedV2Draft>;
  beforeAll(async()=>{
    await query(await readFile("docs/cut-club-message-confirmation-draft/apply-schema.sql","utf8"));
    const ddl=await readFile("docs/cut-club-message-confirmation-draft-v2/schema.UNREGISTERED.sql","utf8");
    await query(ddl);await query(ddl);
    await seed(a);await seed(b);
    vi.stubEnv("OTP_HMAC_SECRET","synthetic-ci-message-confirmation-v2-HMAC-only");
    service=createIsolatedV2Draft(a);
  },60000);
  afterAll(async()=>{vi.unstubAllEnvs();await closePool();});
  it("persists paired request and scope, returns only stored receipt and exactly one consume",async()=>{
    const input=startInput("201001234567");
    await expect(service.start({...input,tenantId:b.tenantId})).rejects.toThrow();
    await expect(service.start({...input,integration:asIntegration(b)})).rejects.toThrow();
    const started=await service.start(input);
    const scope={businessId:a.businessId,integrationId:a.integrationId,channelId:a.channelId,accountKey:a.accountKey,destinationPhone:a.destinationPhone};
    expect(started).toMatchObject({tenantId:a.tenantId,requestId:input.requestId,phone:input.phone,purpose:input.purpose,scope});
    expect(started.expiresAtMs-started.createdAtMs).toBe(120000);
    const consume={...input,challengeId:started.challengeId};
    expect(await service.consume(consume)).toEqual({status:"PENDING",verified:false});
    for(const bad of [{...consume,challengeId:randomUUID()},{...consume,requestId:randomUUID()},{...consume,tenantId:b.tenantId},{...consume,phone:"201199999999"},{...consume,purpose:"CUT_CLUB_SIGNUP" as const},{...consume,integration:asIntegration(b)}]){
      await expect(service.consume(bad)).rejects.toThrow();
    }
    expect(await service.accept(channel(b),event(started.message,input.phone,randomUUID(),b))).toBe(false);
    expect(await service.accept(channel(),event(started.message,"201199999999"))).toBe(false);
    expect(await service.accept(channel(),{...event(started.message,input.phone),fromMe:true})).toBe(false);
    expect(await service.accept(channel(),{...event(started.message,input.phone),provider:"other"})).toBe(false);
    expect(await service.accept(channel(),{...event(started.message,input.phone),upsertType:"append"})).toBe(false);
    expect(await service.accept(channel(),{...event(started.message,input.phone),sourceRemoteJid:"unknown@lid"})).toBe(false);
    const proof=event(started.message,input.phone);
    const vetted=collectLiveConfirmationEvidence(channel(),proof,new Date());
    expect(vetted).not.toBeNull();
    expect(await service.accept(channel(),proof)).toBe(true);
    expect(await service.accept(channel(),proof)).toBe(false);
    const results=await Promise.allSettled([service.consume(consume),service.consume(consume)]);
    const successful=results.filter(x=>x.status==="fulfilled");
    expect(successful).toHaveLength(1);
    expect(results.filter(x=>x.status==="rejected")).toHaveLength(1);
    const verified=successful[0]?.status==="fulfilled"?successful[0].value:null;
    expect(verified).toMatchObject({status:"CONSUMED",verified:true,tenantId:a.tenantId,requestId:input.requestId,challengeId:started.challengeId,phone:input.phone,purpose:input.purpose,scope,inboundAtMs:vetted!.occurredAtUtc.getTime()});
    const stored=await query<{InboundAtUtc:Date;ConsumedAtUtc:Date;Status:string;ReferenceDigest:string}>(`SELECT InboundAtUtc,ConsumedAtUtc,Status,ReferenceDigest FROM dbo.TblCutClubMessageConfirmationV2 WHERE ChallengeID=@id`,[uuid("id",started.challengeId)]);
    expect(verified).toMatchObject({inboundAtMs:stored.recordset[0].InboundAtUtc.getTime(),consumedAtMs:stored.recordset[0].ConsumedAtUtc.getTime()});
    expect(stored.recordset[0].Status).toBe("CONSUMED");
    expect(stored.recordset[0].ReferenceDigest).not.toBe(vetted!.referenceDigest);
    await expect(service.consume(consume)).rejects.toThrow();
  });
  it("isolated HTTP adapter authenticates integration, rejects untrusted scope fields, returns only the stored receipt",async()=>{
    const http=createIsolatedV2HttpDraft(a),input=startInput("201055555555");
    const body={tenantId:input.tenantId,requestId:input.requestId,phone:input.phone,purpose:input.purpose};
    const post=(data:unknown,token?:string)=>new Request("http://localhost/synthetic-v2",{method:"POST",
      headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify(data)});
    expect((await http.start(post(body))).status).toBe(401);
    expect((await http.start(post(body,"wrong"))).status).toBe(401);
    expect((await http.start(post(body,key(b)))).status).toBe(503);
    expect((await http.start(post({...body,scope:{tenantId:a.tenantId}},key(a)))).status).toBe(400);
    expect((await http.start(post({...body,tenantId:b.tenantId},key(a)))).status).toBe(503);
    const startedResponse=await http.start(post(body,key(a)));
    expect(startedResponse.status).toBe(200);
    expect(startedResponse.headers.get("cache-control")).toContain("no-store");
    const started=await startedResponse.json() as {challengeId:string;message:string};
    const consume={...body,challengeId:started.challengeId};
    expect(await (await http.consume(post(consume,key(a)))).json()).toEqual({status:"PENDING",verified:false});
    expect(await service.accept(channel(),event(started.message,input.phone))).toBe(true);
    expect((await http.consume(post(consume,key(b)))).status).toBe(503);
    const receipt=await http.consume(post(consume,key(a)));
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toMatchObject({status:"CONSUMED",verified:true,tenantId:a.tenantId,
      requestId:body.requestId,challengeId:started.challengeId,phone:body.phone,purpose:body.purpose,
      scope:{businessId:a.businessId,integrationId:a.integrationId,channelId:a.channelId,accountKey:a.accountKey,destinationPhone:a.destinationPhone}});
    expect((await http.consume(post(consume,key(a)))).status).toBe(410);
  });
  it("rejects expiry and destination/pair changes, cross-challenge duplicate inbound",async()=>{
    const x=startInput("201011111111"),y=startInput("201022222222"),z=startInput("201033333333");
    const first=await service.start(x),second=await service.start(y),expired=await service.start(z);
    const common=randomUUID();
    expect(await service.accept(channel(),event(first.message,x.phone,common))).toBe(true);
    expect(await service.accept(channel(),event(second.message,y.phone,common))).toBe(false);
    expect(await service.consume({...y,challengeId:second.challengeId})).toEqual({status:"PENDING",verified:false});
    const wrongDestination=createIsolatedV2Draft({...a,destinationPhone:"201098765432"});
    await expect(wrongDestination.consume({...x,challengeId:first.challengeId})).rejects.toThrow();
    await query(`UPDATE dbo.TblCutClubMessageConfirmationV2 SET CreatedAtUtc=DATEADD(SECOND,-121,SYSUTCDATETIME()),ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME()) WHERE ChallengeID=@id`,[uuid("id",expired.challengeId)]);
    expect(await service.accept(channel(),event(expired.message,z.phone))).toBe(false);
    await expect(service.consume({...z,challengeId:expired.challengeId})).rejects.toThrow();
  });
});
