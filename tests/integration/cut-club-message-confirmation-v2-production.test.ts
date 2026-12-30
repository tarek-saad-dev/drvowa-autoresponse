import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {readFile} from "node:fs/promises";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
// Test-runner module mock only, never a runtime option. No external network or real account.
vi.mock("@/modules/otp/message-confirmation-v2-admission",()=>({isMessageConfirmationV2Available:()=>true,
 rejectOffMessageConfirmationV2:()=>Response.json({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},{status:503})}));
import {closePool,query,sql} from "@/lib/db";
import {hashIntegrationApiKey} from "@/lib/security/integration-secrets";
import {canonicalReceiverSignaturePayload,type CanonicalReceiverEvidence} from "@/modules/otp/message-confirmation-v2-receiver";
import {messageConfirmationConfig} from "@/modules/otp/message-confirmation-service";
import {ingestWhatsAppInbound} from "@/modules/messaging/service";
import {POST as capability} from "@/app/api/external/v2/otp/message-confirmation/capability/route";
import {POST as start} from "@/app/api/external/v2/otp/message-confirmation/start/route";
import {POST as consume} from "@/app/api/external/v2/otp/message-confirmation/consume/route";

const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="cut_club_message_test_ci"&&process.env.DB_SERVER==="localhost"&&process.env.CI==="true";
const fixture=()=>({tenantId:randomUUID(),businessId:randomUUID(),integrationId:randomUUID(),channelId:randomUUID(),accountKey:"synthetic-canonical-"+randomUUID(),destinationPhone:"201012345678"});
const a=fixture(),b=fixture();
const {privateKey,publicKey}=generateKeyPairSync("ed25519"),keyId="fixture-independent-receiver";
const key=(f:ReturnType<typeof fixture>)=>"synthetic-canonical-auth-"+f.integrationId;
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const txt=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
async function seed(f:ReturnType<typeof fixture>){
  await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
    VALUES(@businessId,N'Synthetic canonical',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
    INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status,InboundApiKeyHash) VALUES(@integrationId,@businessId,N'DRVO_ERP',N'ACTIVE',@hash);
    INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
    VALUES(@channelId,@businessId,N'WHATSAPP',N'BAILEYS',@accountKey,N'ACTIVE',1);`,
    [uuid("businessId",f.businessId),uuid("integrationId",f.integrationId),uuid("channelId",f.channelId),txt("slug","canonical-"+f.businessId),txt("accountKey",f.accountKey),txt("hash",hashIntegrationApiKey(key(f)))]);
}
async function signedMapping(f:ReturnType<typeof fixture>){
 const observedAtMs=Date.now()-1000;
 const e:Omit<CanonicalReceiverEvidence,"signature">={...f,mappingId:randomUUID(),observedSelfJid:f.destinationPhone+"@s.whatsapp.net",
   evidenceDigest:"a".repeat(64),verifierKeyId:keyId,observedAtMs,expiresAtMs:observedAtMs+180000,status:"ACTIVE"};
 const signature=sign(null,canonicalReceiverSignaturePayload(e),privateKey).toString("base64url");
 await query(`INSERT dbo.TblCutClubVerifiedReceiverV2(MappingID,TenantID,BusinessID,IntegrationID,ChannelID,AccountKey,DestinationPhone,
  ObservedSelfJid,EvidenceDigest,VerifierKeyID,Signature,ObservedAtUtc,ExpiresAtUtc,Status)
  VALUES(@mapping,@tenant,@business,@integration,@channel,@account,@destination,@jid,@digest,@keyId,@signature,@observed,@expires,'ACTIVE')`,
  [uuid("mapping",e.mappingId),uuid("tenant",e.tenantId),uuid("business",e.businessId),uuid("integration",e.integrationId),uuid("channel",e.channelId),
   txt("account",e.accountKey),txt("destination",e.destinationPhone),txt("jid",e.observedSelfJid),txt("digest",e.evidenceDigest),
   txt("keyId",e.verifierKeyId),txt("signature",signature),{name:"observed",type:sql.DateTime2,value:new Date(e.observedAtMs)},
   {name:"expires",type:sql.DateTime2,value:new Date(e.expiresAtMs)}]);
 return {e,signature};
}
const post=(data:unknown,token=key(a))=>new Request("http://localhost/synthetic-canonical",{method:"POST",
 headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data)});
const event=(message:string,phone:string,f=a)=>({accountKey:f.accountKey,provider:"baileys" as const,providerMessageId:randomUUID(),
 externalContactKey:phone+"@s.whatsapp.net",sourceRemoteJid:phone+"@s.whatsapp.net",sourceIsBroadcast:false,fromMe:false,isGroup:false,
 upsertType:"notify",messageTimestamp:new Date().toISOString(),receivedAt:new Date().toISOString(),content:message});
describe.runIf(isolated)("canonical v2 hypothetical production route and signed mapping — synthetic SQL only",()=>{
 let evidence:Awaited<ReturnType<typeof signedMapping>>;
 beforeAll(async()=>{
  for(const path of ["docs/cut-club-message-confirmation-draft/apply-schema.sql","docs/cut-club-message-confirmation-draft-v2/schema.UNREGISTERED.sql",
    "docs/cut-club-verified-receiver-draft-v2/schema.UNREGISTERED.sql"])
    await query(await readFile(path,"utf8"));
  await seed(a);await seed(b);
  vi.stubEnv("OTP_HMAC_SECRET","synthetic-canonical-message-confirmation-secret-only");
  vi.stubEnv("CUT_CLUB_V2_RECEIVER_VERIFIER_KEY_ID",keyId);
  vi.stubEnv("CUT_CLUB_V2_RECEIVER_VERIFIER_PUBLIC_KEY_PEM",publicKey.export({type:"spki",format:"pem"}).toString());
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201099999999");
  evidence=await signedMapping(a);
 },60000);
 afterAll(async()=>{vi.unstubAllEnvs();await closePool();});
 it("authenticates actual staged bearer, resolves signed mapping, consumes inbound once via canonical routes and does not leak private reference",async()=>{
  expect(messageConfirmationConfig({CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"true",CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID:a.businessId,
    CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID:a.integrationId,CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID:a.channelId,
    CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:a.destinationPhone})).toBeNull();
  const scope={businessId:a.businessId,integrationId:a.integrationId,channelId:a.channelId,accountKey:a.accountKey,destinationPhone:a.destinationPhone};
  const cap=await capability(post({tenantId:a.tenantId}));
  expect(cap.status).toBe(200);
  expect(await cap.json()).toEqual({available:true,tenantId:a.tenantId,scope});
  expect((await capability(post({tenantId:a.tenantId},key(b)))).status).toBe(503);
  expect((await capability(post({tenantId:b.tenantId}))).status).toBe(503);
  expect((await capability(post({tenantId:a.tenantId,scope}))).status).toBe(400);
  expect((await capability(post({tenantId:a.tenantId},"synthetic-wrong"))).status).toBe(401);
  const body={tenantId:a.tenantId,requestId:randomUUID(),phone:"201055555555",purpose:"LOGIN"};
  const startedResponse=await start(post(body));expect(startedResponse.status).toBe(200);
  const started=await startedResponse.json() as {challengeId:string;message:string};
  expect(started).toMatchObject({...body,scope});
  const consumeBody={...body,challengeId:started.challengeId};
  expect(await (await consume(post(consumeBody))).json()).toEqual({status:"PENDING",verified:false});
  expect(await ingestWhatsAppInbound(event(started.message,"201066666666"))).toMatchObject({outcome:"ignored",reason:"login_confirmation"});
  expect(await (await consume(post(consumeBody))).json()).toEqual({status:"PENDING",verified:false});
  const proof=event(started.message,body.phone);
  expect(await ingestWhatsAppInbound(proof)).toMatchObject({outcome:"ignored",reason:"login_confirmation"});
  const result=await consume(post(consumeBody));expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({status:"CONSUMED",verified:true,...body,scope,challengeId:started.challengeId});
  expect((await consume(post(consumeBody))).status).toBe(410);
  const rows=await query(`SELECT MessageID FROM dbo.TblMessage WHERE ChannelConnectionID=@channel AND ProviderMessageID=@message`,
   [uuid("channel",a.channelId),txt("message",proof.providerMessageId)]);
  expect(rows.recordset).toHaveLength(0);
 });
 it("revoked or modified signed mapping denies capability and subsequent writes",async()=>{
  await query(`UPDATE dbo.TblCutClubVerifiedReceiverV2 SET DestinationPhone=N'201098765432',ObservedSelfJid=N'201098765432@s.whatsapp.net' WHERE MappingID=@id`,[uuid("id",evidence.e.mappingId)]);
  expect((await capability(post({tenantId:a.tenantId}))).status).toBe(503);
  expect((await start(post({tenantId:a.tenantId,requestId:randomUUID(),phone:"201066666666",purpose:"LOGIN"}))).status).toBe(503);
  await query(`UPDATE dbo.TblCutClubVerifiedReceiverV2 SET Status='REVOKED' WHERE MappingID=@id`,[uuid("id",evidence.e.mappingId)]);
  expect((await capability(post({tenantId:a.tenantId}))).status).toBe(503);
 });
});
