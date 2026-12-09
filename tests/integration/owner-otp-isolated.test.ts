import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closePool, query, sql } from "@/lib/db";
import { hashIntegrationApiKey } from "@/lib/security/integration-secrets";
import { createChannelConnectionShell } from "@/modules/channels/repository";
import { PLATFORM_OWNER_OTP_TYPE, PLATFORM_SIGNUP_OTP_TYPE, OWNER_CONTACT_OTP_PURPOSE, PLATFORM_OWNER_RECOVERY_OTP_TYPE, OWNER_RESET_OTP_PURPOSE } from "@/modules/integrations/otp-scope";
import { POST as send } from "@/app/api/external/v1/otp/send/route";
import { POST as verify } from "@/app/api/external/v1/otp/verify/route";
import { hashOtpCode } from "@/modules/otp/crypto";

// Real bearer lookup, SQL transaction, HMAC, attempts and route handlers.
// Replace only WhatsApp transport and quota accounting; never send messages.
const state=vi.hoisted(()=>({deliveries:0,code:"",unknown:false}));
vi.mock("@/modules/channels/runtime-client",async(importOriginal)=>{
  const real=await importOriginal<typeof import("@/modules/channels/runtime-client")>();
  return {...real,sendAccountMessage:async(params:{message:string})=>{
    state.deliveries++;
    state.code=/\*(\d{6})\*/.exec(params.message)?.[1]??"";
    if(!state.code)throw new Error("FIXTURE_CODE_NOT_FOUND");
    return state.unknown?{success:false,code:"OUTBOUND_RESULT_UNKNOWN",status:"unknown"}:{success:true,messageId:"fixture-only"};
  }};
});
vi.mock("@/modules/billing/entitlements",async(importOriginal)=>{
  const real=await importOriginal<typeof import("@/modules/billing/entitlements")>();
  return {...real,reserveQuota:async()=>undefined,consumeQuotaReservation:async()=>undefined,releaseQuotaReservation:async()=>undefined};
});

const enabled=process.env.DRVO_OWNER_OTP_SQL_FIXTURE==="1";
describe.runIf(enabled)("owner OTP real provider SQL and route integration (no external transport)",()=>{
  const a=randomUUID(),b=randomUUID();
  const keys={recovery:randomBytes(32).toString("hex"),ownerA:randomBytes(32).toString("hex"),ownerB:randomBytes(32).toString("hex"),signup:randomBytes(32).toString("hex"),erp:randomBytes(32).toString("hex")};
  const phone="201012345678";
  let checkedIdentity=false;
  const uid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
  function request(action:string,key:string,body:object){
    return new Request("http://127.0.0.1/api/external/v1/otp/"+action,{method:"POST",headers:{"authorization":"Bearer "+key,"content-type":"application/json"},body:JSON.stringify(body)});
  }
  const sendBody=(p:string,requestId=randomUUID())=>({phone:p,purpose:OWNER_CONTACT_OTP_PURPOSE,requestId});
  const verifyBody=(p:string,challengeId:string,code:string)=>({phone:p,purpose:OWNER_CONTACT_OTP_PURPOSE,challengeId,code});
  beforeAll(async()=>{
    if(process.env.GITHUB_ACTIONS!=="true"||process.env.CI!=="true"||process.env.DRVO_TEST_ISOLATED_DB!=="1"||
      process.env.DB_NAME!=="crm_ephemeral_ci"||!["localhost","127.0.0.1"].includes(process.env.DB_SERVER??"")||process.env.DB_USER!=="sa")
      throw new Error("OWNER_OTP_SQL_FIXTURE_REFUSED");
    const identity=await query<{db:string;login:string}>("SELECT DB_NAME() AS db, SUSER_SNAME() AS login");
    expect(identity.recordset).toEqual([{db:"crm_ephemeral_ci",login:"sa"}]);
    checkedIdentity=true;
    vi.stubEnv("DRVO_OWNER_OTP_ISOLATED_QA","1");
    vi.stubEnv("DRVO_OWNER_RECOVERY_OTP_QA","1");
    vi.stubEnv("OTP_HMAC_SECRET",randomBytes(32).toString("hex"));
    for(const business of [a,b]){
      await query(`INSERT INTO dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
        VALUES(@id,N'Owner OTP fixture',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE')`,
        [uid("id",business),{name:"slug",type:sql.NVarChar(100),value:"owner-otp-"+business}]);
      await createChannelConnectionShell({businessId:business,status:"ACTIVE",isActive:true,externalAccountKey:"fixture-"+business});
    }
    for(const [business,type,key] of [[a,PLATFORM_OWNER_RECOVERY_OTP_TYPE,keys.recovery],[a,PLATFORM_OWNER_OTP_TYPE,keys.ownerA],[b,PLATFORM_OWNER_OTP_TYPE,keys.ownerB],[a,PLATFORM_SIGNUP_OTP_TYPE,keys.signup],[a,"DRVO_ERP",keys.erp]] as const){
      await query(`INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status,InboundApiKeyHash)
        VALUES(@id,@business,@type,N'ACTIVE',@hash)`,[uid("id",randomUUID()),uid("business",business),
          {name:"type",type:sql.NVarChar(64),value:type},{name:"hash",type:sql.NVarChar(128),value:hashIntegrationApiKey(key)}]);
    }
  });
  afterAll(async()=>{
    // Disposable service owns fixture expiry. No DELETE against a preexisting DB.
    vi.unstubAllEnvs();
    if(checkedIdentity)await closePool();
  });
  it("rejects old keys, unknown key and wrong purpose with no send",async()=>{
    for(const key of [keys.signup,keys.erp,"unknown-fixture-key"])
      expect((await send(request("send",key,sendBody(phone)))).status).toBe(403);
    expect((await send(request("send",keys.ownerA,{...sendBody(phone),purpose:"SIGNUP"}))).status).toBe(403);
    expect(state.deliveries).toBe(0);
  });
  it("issues one challenge, hashes OTP, enforces durable cooldown, isolates keys and consumes once",async()=>{
    const body=sendBody(phone);
    const response=await send(request("send",keys.ownerA,body));
    expect(response.status).toBe(200);
    const sent=await response.json();
    expect(sent).toMatchObject({status:"SENT",purpose:OWNER_CONTACT_OTP_PURPOSE,phoneNormalized:phone});
    const code=state.code;
    const saved=await query<{CodeHash:string;Status:string}>("SELECT CodeHash,Status FROM dbo.TblOtpChallenge WHERE ChallengeID=@id",[uid("id",sent.challengeId)]);
    expect(saved.recordset[0]?.Status).toBe("SENT");
    expect(saved.recordset[0]?.CodeHash===hashOtpCode({businessId:a,challengeId:sent.challengeId,phone,purpose:OWNER_CONTACT_OTP_PURPOSE,code})).toBe(true);
    expect(JSON.stringify(sent).includes('"code"')).toBe(false);
    const replay=await send(request("send",keys.ownerA,body));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({challengeId:sent.challengeId,idempotentReplay:true});
    expect(state.deliveries).toBe(1);
    expect((await send(request("send",keys.ownerA,sendBody(phone)))).status).toBe(429);
    expect((await verify(request("verify",keys.ownerB,verifyBody(phone,sent.challengeId,code)))).status).toBe(400);
    expect((await verify(request("verify",keys.signup,verifyBody(phone,sent.challengeId,code)))).status).toBe(403);
    expect((await verify(request("verify",keys.ownerA,verifyBody("201112345678",sent.challengeId,code)))).status).toBe(400);
    // Both contenders use uppercase IDs: exactly one must succeed, proving
    // case normalization in HMAC verification as well as atomic consumption.
    const responses=await Promise.all([1,2].map(()=>verify(request("verify",keys.ownerA,verifyBody(phone,sent.challengeId.toUpperCase(),code)))));
    expect(responses.map(r=>r.status).sort()).toEqual([200,400]);
    const successful=responses.find(r=>r.status===200)!;
    expect(await successful.json()).toMatchObject({verified:true,challengeId:sent.challengeId,phoneNormalized:phone,purpose:OWNER_CONTACT_OTP_PURPOSE});
    expect((await verify(request("verify",keys.ownerA,verifyBody(phone,sent.challengeId,code)))).status).toBe(400);
    console.log("PASS real provider SQL: scope, HMAC, idempotency, cooldown, cross-key denial, atomic one-time consume");
  });
  it("locks after five wrong codes, denies expired and uncertain delivery",async()=>{
    const lockPhone="201212345678";
    const locked=await send(request("send",keys.ownerA,sendBody(lockPhone)));
    expect(locked.status).toBe(200);
    const lockId=(await locked.json()).challengeId;
    const correct=state.code,wrong=correct==="000000"?"000001":"000000";
    for(let i=0;i<5;i++)expect((await verify(request("verify",keys.ownerA,verifyBody(lockPhone,lockId,wrong)))).status).toBe(400);
    const lock=await query<{Status:string;AttemptCount:number}>("SELECT Status,AttemptCount FROM dbo.TblOtpChallenge WHERE ChallengeID=@id",[uid("id",lockId)]);
    expect(lock.recordset).toEqual([{Status:"LOCKED",AttemptCount:5}]);
    expect((await verify(request("verify",keys.ownerA,verifyBody(lockPhone,lockId,correct)))).status).toBe(400);
    const expPhone="201512345678";
    const exp=await send(request("send",keys.ownerA,sendBody(expPhone)));
    expect(exp.status).toBe(200);
    const expId=(await exp.json()).challengeId;
    await query("UPDATE dbo.TblOtpChallenge SET ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME()) WHERE BusinessID=@business AND ChallengeID=@id",[uid("business",a),uid("id",expId)]);
    expect((await verify(request("verify",keys.ownerA,verifyBody(expPhone,expId,state.code)))).status).toBe(410);
    state.unknown=true;
    const unknownPhone="201012345679";
    const unknown=await send(request("send",keys.ownerA,sendBody(unknownPhone)));
    expect(unknown.status).toBe(202);
    const unknownId=(await unknown.json()).challengeId;
    expect((await verify(request("verify",keys.ownerA,verifyBody(unknownPhone,unknownId,state.code)))).status).toBe(409);
    console.log("PASS real provider SQL: durable five-attempt lock, expiry and uncertain delivery denial");
  });

  it("connects exact Casher QA HTTP client to actual DRVOWA handlers and SQL",async()=>{
    // The runner checks out only the pinned public Casher source paths.
    // No copy of the client logic, no remote host, no production settings.
    const source=resolve(".owner-otp-casher-qa/src/lib/auth/staffOwnerOtpQaClient.ts");
    if(!existsSync(source))throw new Error("CASher_OTP_PINNED_SOURCE_REQUIRED");
    const {createOwnerOtpQaClient,createOwnerRecoveryOtpQaClient}=await import(/* @vite-ignore */ source);
    vi.stubEnv("STAFF_EPOCH_DISPOSABLE_SQL","1");
    state.unknown=false;
    const bridge=createServer(async(req,res)=>{
      try {
        if(req.method!=="POST"||!["/api/external/v1/otp/send","/api/external/v1/otp/verify"].includes(req.url??"")){
          res.writeHead(404).end();return;
        }
        let body="";
        for await(const chunk of req){body+=String(chunk);if(body.length>4096){res.writeHead(413).end();return;}}
        const request=new Request("http://127.0.0.1"+req.url,{
          method:"POST",headers:{authorization:req.headers.authorization??"","content-type":"application/json"},body,
        });
        const response=await (req.url?.endsWith("/send")?send(request):verify(request));
        res.writeHead(response.status,{"content-type":"application/json","cache-control":"no-store"});
        res.end(await response.text());
      } catch {res.writeHead(500).end();}
    });
    await new Promise<void>((ok,fail)=>{bridge.once("error",fail);bridge.listen(0,"127.0.0.1",ok);});
    try{
      const url="http://127.0.0.1:"+(bridge.address() as AddressInfo).port;
      const client=createOwnerOtpQaClient({baseUrl:url,apiKey:keys.ownerA});
      const other=createOwnerOtpQaClient({baseUrl:url,apiKey:keys.ownerB});
      const old=createOwnerOtpQaClient({baseUrl:url,apiKey:keys.signup});
      const p="201012345680",id=randomUUID(),before=state.deliveries;
      await expect(old.send(p,id)).rejects.toThrow("OWNER_OTP_UNAVAILABLE");
      const sent=await client.send(p,id),code=state.code;
      expect(await client.send(p,id)).toEqual(sent);
      expect(state.deliveries-before).toBe(1);
      await expect(client.send(p,randomUUID())).rejects.toThrow("OWNER_OTP_RATE_LIMITED");
      await expect(other.verify(p,sent.challengeId,code)).rejects.toThrow("OWNER_OTP_INVALID");
      await expect(client.verify(p,sent.challengeId,code==="000000"?"000001":"000000")).rejects.toThrow("OWNER_OTP_INVALID");
      const checked=await client.verify(p,sent.challengeId.toUpperCase(),code);
      expect(checked).toEqual({verified:true,purpose:OWNER_CONTACT_OTP_PURPOSE,phoneNormalized:p,challengeId:sent.challengeId});
      await expect(client.verify(p,sent.challengeId,code)).rejects.toThrow("OWNER_OTP_INVALID");
      const rows=await query<{Status:string;AttemptCount:number}>("SELECT Status,AttemptCount FROM dbo.TblOtpChallenge WHERE ChallengeID=@id",[uid("id",sent.challengeId)]);
      expect(rows.recordset).toEqual([{Status:"VERIFIED",AttemptCount:1}]);
      console.log("PASS cross-repo loopback HTTP: pinned Casher client + actual DRVOWA handlers + real provider SQL");
      const recovery=createOwnerRecoveryOtpQaClient({baseUrl:url,apiKey:keys.recovery});
      const wrongRecovery=createOwnerRecoveryOtpQaClient({baseUrl:url,apiKey:keys.ownerA});
      const wrongEnrollment=createOwnerOtpQaClient({baseUrl:url,apiKey:keys.recovery});
      await expect(wrongRecovery.send(p,randomUUID())).rejects.toThrow("OWNER_OTP_UNAVAILABLE");
      await expect(wrongEnrollment.send(p,randomUUID())).rejects.toThrow("OWNER_OTP_UNAVAILABLE");
      const reset=await recovery.send(p,randomUUID()),resetCode=state.code;
      expect(reset.purpose).toBe(OWNER_RESET_OTP_PURPOSE);
      await expect(client.verify(p,reset.challengeId,resetCode)).rejects.toThrow("OWNER_OTP_INVALID");
      const resetChecked=await recovery.verify(p,reset.challengeId,resetCode);
      expect(resetChecked).toMatchObject({verified:true,purpose:OWNER_RESET_OTP_PURPOSE,challengeId:reset.challengeId});
      await expect(recovery.verify(p,reset.challengeId,resetCode)).rejects.toThrow("OWNER_OTP_INVALID");
      state.unknown=true;
      const unknown=await send(request("send",keys.recovery,{...sendBody("201012345685"),purpose:OWNER_RESET_OTP_PURPOSE}));
      expect(unknown.status).toBe(202);
      const unknownId=(await unknown.json()).challengeId;
      expect((await verify(request("verify",keys.recovery,{...verifyBody("201012345685",unknownId,state.code),purpose:OWNER_RESET_OTP_PURPOSE}))).status).toBe(409);
      state.unknown=false;
      console.log("PASS cross-repo recovery OTP: separate key/purpose, no enrollment fallback, replay and uncertain delivery denied");
    }finally{
      await new Promise<void>((ok,fail)=>{bridge.close(err=>err?fail(err):ok());bridge.closeAllConnections();});
    }
  });
});
