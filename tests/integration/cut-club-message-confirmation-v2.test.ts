import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mssql from "mssql";
import { createIsolatedMessageDraftWriter } from "../fixtures/casher-message-draft/messageConfirmationDraftWriter";
import type { ProviderStarted, ProviderReceipt } from "../fixtures/casher-message-draft/messageConfirmationDraftPolicy";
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

const casherDir="tests/fixtures/casher-message-draft";
const casherDigest=(v:string)=>createHash("sha256").update(v).digest("hex");
async function assertPinnedCasherCopies(){
  const manifest=JSON.parse(await readFile(casherDir+"/manifest.json","utf8")) as {commit:string;files:{file:string;gitBlobSha:string}[]};
  expect(manifest.commit).toBe("fd5127230aa7d0b2c5ec17de75b9f7b3144e5f4a");
  expect(manifest.files).toHaveLength(5);
  for(const file of manifest.files){
    const bytes=await readFile(casherDir+"/"+file.file);
    const blob=createHash("sha1").update("blob "+bytes.byteLength+"\0").update(bytes).digest("hex");
    expect(blob,file.file).toBe(file.gitBlobSha);
  }
}
it("paired fixture contains byte-identical pinned Casher source and schemas",assertPinnedCasherCopies);
async function newCasherFixture(tenantId:string,foreignId:string,phone:string){
  // Separate database on the exact disposable localhost SQL service; never
  // read credentials or permit a nonlocal host. Reject any existing database.
  if(!isolated||process.env.CI!=="true"||process.env.CLOUD_DB_SERVER||process.env.DB_USER!=="sa"||
    process.env.DB_PASSWORD!=="MessageCI-only-7aF!42"||process.env.DB_PORT!=="1433")throw Error("PAIRED_FIXTURE_ISOLATED_ONLY");
  await assertPinnedCasherCopies();
  const config={server:"127.0.0.1",port:1433,user:"sa",password:process.env.DB_PASSWORD,
    options:{encrypt:false,trustServerCertificate:true}};
  const master=await new mssql.ConnectionPool({...config,database:"master"}).connect();
  try{
    const current=await master.request().query<{DBID:number|null}>("SELECT DB_ID(N'last132_agent') AS DBID");
    if(current.recordset[0]?.DBID!==null)throw Error("PAIRED_FIXTURE_ALREADY_EXISTS");
    await master.request().batch("CREATE DATABASE last132_agent");
  }finally{await master.close();}
  let pool=await new mssql.ConnectionPool({...config,database:"last132_agent"}).connect();
  try{
    for(const path of ["prerequisites.SYNTHETIC.sql","026-schema.sql","042-schema.sql"])
      await pool.request().batch(await readFile(casherDir+"/"+path,"utf8"));
    const account=randomUUID(),foreignAccount=randomUUID(),oldToken="legacy-synthetic-"+randomUUID();
    await pool.request().input("tenant",mssql.UniqueIdentifier,tenantId).input("foreign",mssql.UniqueIdentifier,foreignId)
      .input("account",mssql.UniqueIdentifier,account).input("foreignAccount",mssql.UniqueIdentifier,foreignAccount)
      .input("phone",mssql.NVarChar(20),phone).input("oldDigest",mssql.Char(64),casherDigest(oldToken))
      .query(`INSERT dbo.Tenant(TenantId,Code,Status) VALUES(@tenant,N'PAIRED_TEST',N'active'),(@foreign,N'PAIRED_FOREIGN',N'active');
        INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(99,@tenant,@phone,N'Synthetic only');
        INSERT dbo.CutClubMemberAccount(AccountID,TenantId,PhoneNormalized,LegacyClientID,LinkStatus,LinkApprovedAtUtc,LinkProofType)
          VALUES(@account,@tenant,@phone,99,'ACTIVE',SYSUTCDATETIME(),'VERIFIED_PHONE_UNIQUE');
        INSERT dbo.CutClubMemberAccount(AccountID,TenantId,PhoneNormalized,LinkStatus) VALUES(@foreignAccount,@foreign,@phone,'UNLINKED');
        INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc) VALUES(@oldDigest,@tenant,@account,DATEADD(DAY,1,SYSUTCDATETIME()));`);
    await pool.request().batch(await readFile(casherDir+"/schema.UNREGISTERED.sql","utf8"));
    // The exact 026 and 042 migrations SET NOCOUNT ON for their SQL connection.
    // Use a fresh pool for the writer, as the original Casher SQL CI does, so
    // SQL affected-row receipts are genuine rather than suppressed by DDL session state.
    await pool.close();
    pool=await new mssql.ConnectionPool({...config,database:"last132_agent"}).connect();
    const preflight=await pool.request().input("tenant",mssql.UniqueIdentifier,tenantId)
      .query<{NoCount:number;ActiveTenant:number}>(`SELECT CASE WHEN (@@OPTIONS & 512)=512 THEN 1 ELSE 0 END AS NoCount,
        (SELECT COUNT(*) FROM dbo.Tenant WHERE TenantId=@tenant AND Status=N\'active\') AS ActiveTenant`);
    if(preflight.recordset[0]?.NoCount!==0||preflight.recordset[0]?.ActiveTenant!==1)throw Error("PAIRED_FIXTURE_SESSION_PREFLIGHT_FAILED");
    // Pinned Casher factory requires the absence of any global DB_SERVER.
    // Temporarily isolate that exact factory invocation only. Existing provider
    // DB configuration is verified local above and restored before any other work.
    const names=["DB_SERVER","CUT_CLUB_EPHEMERAL_SQL","CUT_CLUB_EPHEMERAL_HOST"] as const;
    const previous=Object.fromEntries(names.map(n=>[n,process.env[n]]));
    let writer:Awaited<ReturnType<typeof createIsolatedMessageDraftWriter>>;
    try{
      delete process.env.DB_SERVER;
      process.env.CUT_CLUB_EPHEMERAL_SQL="1";
      process.env.CUT_CLUB_EPHEMERAL_HOST="127.0.0.1";
      writer=await createIsolatedMessageDraftWriter(pool);
    }finally{
      for(const n of names){if(previous[n]===undefined)delete process.env[n];else process.env[n]=previous[n];}
    }
    return {pool,writer,account,foreignAccount,oldToken};
  }catch(error){await pool.close();throw error;}
}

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
  it("paired provider bearer HTTP and byte-identical Casher SQL consume one unchanged receipt without fresh OTP spend",async()=>{
    const input=startInput("201077777777"),http=createIsolatedV2HttpDraft(a);
    const fixture=await newCasherFixture(a.tenantId,b.tenantId,input.phone);
    const {pool,writer,account,foreignAccount,oldToken}=fixture;
    const browserDigest=casherDigest(randomUUID()),lease=randomUUID();
    const scope={businessId:a.businessId,integrationId:a.integrationId,channelId:a.channelId,accountKey:a.accountKey,destinationPhone:a.destinationPhone};
    const body={tenantId:input.tenantId,requestId:input.requestId,phone:input.phone,purpose:input.purpose};
    const post=(data:unknown,token=key(a))=>new Request("http://localhost/synthetic-v2",{method:"POST",
      headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data)});
    try{
      expect(await writer.maySpend(a.tenantId,oldToken,60_000)).toBe(false);
      const startResponse=await http.start(post(body));
      expect(startResponse.status).toBe(200);
      const started=await startResponse.json() as ProviderStarted;
      const expected={...body,scope,browserTokenDigest:browserDigest};
      // Expected fields are independent local state. The actual reply is unchanged.
      await expect(writer.prepare(started,{...expected,scope:{...scope,channelId:randomUUID()}})).rejects.toThrow("INVALID_PENDING");
      await writer.prepare(started,expected);
      expect(await writer.claim(b.tenantId,browserDigest,randomUUID())).toBeNull();
      expect(await writer.claim(a.tenantId,casherDigest("different-browser"),randomUUID())).toBeNull();
      expect(await writer.claim(a.tenantId,browserDigest,lease)).toMatchObject({status:"VERIFYING",challengeId:started.challengeId,lease});
      const consume={...body,challengeId:started.challengeId};
      const pending=await http.consume(post(consume));
      expect(await pending.json()).toEqual({status:"PENDING",verified:false});
      expect(await service.accept(channel(),event(started.message,"201199999999"))).toBe(false);
      expect(await service.accept(channel(),{...event(started.message,input.phone),upsertType:"append"})).toBe(false);
      expect((await http.consume(post({...consume,purpose:"CUT_CLUB_SIGNUP"}))).status).toBe(410);
      expect((await http.consume(post(consume,key(b)))).status).toBe(503);
      expect(await service.accept(channel(),event(started.message,input.phone))).toBe(true);
      const response=await http.consume(post(consume));
      expect(response.status).toBe(200);
      // Pass exact JSON from authenticated provider adapter; do not reconstruct receipt.
      const receipt=await response.json() as ProviderReceipt;
      expect(receipt).toMatchObject({status:"CONSUMED",verified:true,challengeId:started.challengeId,scope});
      await expect(writer.consume(b.tenantId,browserDigest,lease,receipt,scope,async()=>account)).rejects.toThrow("MESSAGE_PROOF_DENIED");
      await expect(writer.consume(a.tenantId,casherDigest("different-browser"),lease,receipt,scope,async()=>account)).rejects.toThrow("MESSAGE_PROOF_DENIED");
      await expect(writer.consume(a.tenantId,browserDigest,randomUUID(),receipt,scope,async()=>account)).rejects.toThrow("MESSAGE_PROOF_DENIED");
      await expect(writer.consume(a.tenantId,browserDigest,lease,receipt,{...scope,accountKey:"wrong"},async()=>account)).rejects.toThrow("MESSAGE_PROOF_DENIED");
      await expect(writer.consume(a.tenantId,browserDigest,lease,receipt,scope,async()=>foreignAccount)).rejects.toThrow("ACCOUNT_SCOPE_DENIED");
      const claim=()=>writer.consume(a.tenantId,browserDigest,lease,receipt,scope,async()=>account);
      const outcomes=await Promise.allSettled([claim(),claim()]);
      expect(outcomes.filter(x=>x.status==="fulfilled")).toHaveLength(1);
      const won=outcomes.find(x=>x.status==="fulfilled") as PromiseFulfilledResult<string>;
      const session=await pool.request().input("digest",mssql.Char(64),casherDigest(won.value))
        .query("SELECT AuthProofMethod,OtpVerifiedAtUtc,AuthProofChallengeID FROM dbo.CutClubCustomerSession WHERE TokenDigest=@digest");
      expect(session.recordset[0]?.AuthProofMethod).toBe("WHATSAPP_MESSAGE");
      expect(session.recordset[0]?.OtpVerifiedAtUtc).toBeNull();
      expect(String(session.recordset[0]?.AuthProofChallengeID).toLowerCase()).toBe(started.challengeId);
      const stored=await pool.request().input("challenge",mssql.UniqueIdentifier,started.challengeId)
        .query<{InboundAtUtc:Date;ProviderConsumedAtUtc:Date;Status:string}>("SELECT InboundAtUtc,ProviderConsumedAtUtc,Status FROM dbo.CutClubMessagePending WHERE ChallengeID=@challenge");
      expect(stored.recordset[0]?.Status).toBe("CONSUMED");
      expect(stored.recordset[0]?.InboundAtUtc.getTime()).toBe(receipt.inboundAtMs);
      expect(stored.recordset[0]?.ProviderConsumedAtUtc.getTime()).toBe(receipt.consumedAtMs);
      const paused=process.env.CUT_CLUB_OTP_DISABLED;
      try{process.env.CUT_CLUB_OTP_DISABLED="true";
        expect(await writer.maySpend(a.tenantId,won.value,60_000)).toBe(false);
        expect(await writer.maySpend(a.tenantId,oldToken,60_000)).toBe(false);
      }finally{if(paused===undefined)delete process.env.CUT_CLUB_OTP_DISABLED;else process.env.CUT_CLUB_OTP_DISABLED=paused;}
      expect((await http.consume(post(consume))).status).toBe(410);
      await expect(claim()).rejects.toThrow("MESSAGE_PROOF_DENIED");
    }finally{await pool.close();}
  },60_000);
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
