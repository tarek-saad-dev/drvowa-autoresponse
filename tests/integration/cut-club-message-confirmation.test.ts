import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
// Historical V1 isolated fixture only: runtime gate remains literal OFF.
vi.mock("@/modules/otp/message-confirmation-v1-admission",()=>({isMessageConfirmationV1Available:()=>true}));
import { closePool,query,sql } from "@/lib/db";
import type { Integration } from "@/types/domain";
import { startMessageConfirmation,acceptMessageConfirmation,consumeMessageConfirmation } from "@/modules/otp/message-confirmation-service";
import { ingestWhatsAppInbound } from "@/modules/messaging/service";
import { redactMirroredOtp,MESSAGE_CONFIRMATION_INBOX_MARKER } from "@/modules/otp/redaction";

const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="cut_club_message_test_ci"&&process.env.DB_SERVER==="localhost";
const fixture=()=>({businessId:randomUUID(),integrationId:randomUUID(),channelConnectionId:randomUUID(),accountKey:"synthetic-"+randomUUID()});
const a=fixture(),b=fixture();
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const txt=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
const asIntegration=(f:ReturnType<typeof fixture>):Integration=>({integrationId:f.integrationId,businessId:f.businessId,type:"DRVO_ERP",status:"ACTIVE",externalReference:null,configJson:null,createdAtUtc:new Date(),updatedAtUtc:new Date()});
async function seed(f:ReturnType<typeof fixture>){
  await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
    VALUES(@businessId,N'Synthetic confirmation',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
    INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status) VALUES(@integrationId,@businessId,N'DRVO_ERP',N'ACTIVE');
    INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
    VALUES(@channelConnectionId,@businessId,N'WHATSAPP',N'BAILEYS',@accountKey,N'ACTIVE',1);`,
    [uuid("businessId",f.businessId),uuid("integrationId",f.integrationId),uuid("channelConnectionId",f.channelConnectionId),txt("slug","confirm-"+f.businessId),txt("accountKey",f.accountKey)]);
}
const login=(phone:string,f=a)=>({integration:asIntegration(f),phone,purpose:"LOGIN" as const});
function event(message:string,phone:string,providerMessageId=randomUUID(),f=a){
  return {accountKey:f.accountKey,provider:"baileys" as const,providerMessageId,externalContactKey:phone+"@s.whatsapp.net",
    sourceRemoteJid:phone+"@s.whatsapp.net",sourceIsBroadcast:false,fromMe:false,isGroup:false,upsertType:"notify",
    messageTimestamp:new Date().toISOString(),receivedAt:new Date().toISOString(),content:message};
}
describe.runIf(isolated)("synthetic SQL message confirmation — no WhatsApp send",()=>{
  beforeAll(async()=>{
    const migration=await readFile("docs/cut-club-message-confirmation-draft/apply-schema.sql","utf8");
    await query(migration);await query(migration);
    await seed(a);await seed(b);
    vi.stubEnv("OTP_HMAC_SECRET","synthetic-ci-message-confirmation-secret-only");
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID",a.businessId);
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID",a.integrationId);
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID",a.channelConnectionId);
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201012345678");
  },60000);
  afterAll(async()=>{vi.unstubAllEnvs();await closePool();});
  it("only genuine scoped live message makes exactly one consume possible",async()=>{
    const phone="201001234567";
    const started=await startMessageConfirmation({...login(phone),requestId:randomUUID()});
    const input={...login(phone),challengeId:started.challengeId};
    expect(await consumeMessageConfirmation(input)).toEqual({status:"PENDING",verified:false});
    await expect(consumeMessageConfirmation({...input,phone:"201199999999"})).rejects.toThrow();
    await expect(consumeMessageConfirmation({...input,integration:asIntegration(b)})).rejects.toThrow();
    expect(await acceptMessageConfirmation(a,event(started.message,"201199999999"))).toBe(false);
    expect(await acceptMessageConfirmation(b,event(started.message,phone,randomUUID(),b))).toBe(false);
    expect(await acceptMessageConfirmation(a,{...event(started.message,phone),upsertType:"append"})).toBe(false);
    expect(await acceptMessageConfirmation(a,{...event(started.message,phone),fromMe:true})).toBe(false);
    expect(await consumeMessageConfirmation(input)).toEqual({status:"PENDING",verified:false});
    const proof=event(started.message,phone);
    expect(await ingestWhatsAppInbound(proof)).toMatchObject({outcome:"ignored",reason:"login_confirmation"});
    expect(await acceptMessageConfirmation(a,proof)).toBe(false);
    const calls=await Promise.allSettled([consumeMessageConfirmation(input),consumeMessageConfirmation(input)]);
    expect(calls.filter(x=>x.status==="fulfilled"&&x.value.verified)).toHaveLength(1);
    expect(calls.filter(x=>x.status==="rejected")).toHaveLength(1);
    await expect(consumeMessageConfirmation(input)).rejects.toThrow();
    const db=await query<{ReferenceDigest:string;Status:string;InboundProviderMessageID:string}>(`SELECT ReferenceDigest,Status,InboundProviderMessageID FROM dbo.TblCutClubMessageConfirmation WHERE ChallengeID=@id`,[uuid("id",started.challengeId)]);
    expect(db.recordset[0]).toMatchObject({Status:"CONSUMED",InboundProviderMessageID:proof.providerMessageId});
    expect(db.recordset[0].ReferenceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(started.message).not.toContain(db.recordset[0].ReferenceDigest);
    const message=await query(`SELECT MessageID FROM dbo.TblMessage WHERE ChannelConnectionID=@channel AND ProviderMessageID=@provider`,[uuid("channel",a.channelConnectionId),txt("provider",proof.providerMessageId)]);
    expect(message.recordset).toHaveLength(0);
    expect(redactMirroredOtp({direction:"INBOUND",text:started.message})).toBe(MESSAGE_CONFIRMATION_INBOX_MARKER);
  });
  it("expired, duplicate provider events and disabled scope cannot mint a verified response",async()=>{
    const p1="201011111111",p2="201022222222",p3="201033333333";
    const first=await startMessageConfirmation({...login(p1),requestId:randomUUID()});
    const second=await startMessageConfirmation({...login(p2),requestId:randomUUID()});
    const id=randomUUID();
    expect(await acceptMessageConfirmation(a,event(first.message,p1,id))).toBe(true);
    expect(await acceptMessageConfirmation(a,event(second.message,p2,id))).toBe(false);
    expect(await consumeMessageConfirmation({...login(p2),challengeId:second.challengeId})).toEqual({status:"PENDING",verified:false});
    const expired=await startMessageConfirmation({...login(p3),requestId:randomUUID()});
    await query(`UPDATE dbo.TblCutClubMessageConfirmation SET CreatedAtUtc=DATEADD(SECOND,-121,SYSUTCDATETIME()),ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME()) WHERE ChallengeID=@id`,[uuid("id",expired.challengeId)]);
    expect(await acceptMessageConfirmation(a,event(expired.message,p3))).toBe(false);
    await expect(consumeMessageConfirmation({...login(p3),challengeId:expired.challengeId})).rejects.toThrow();
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","false");
    try {
      await expect(startMessageConfirmation({...login("201044444444"),requestId:randomUUID()})).rejects.toThrow();
      expect(await acceptMessageConfirmation(a,event(second.message,p2))).toBe(false);
      await expect(consumeMessageConfirmation({...login(p1),challengeId:first.challengeId})).rejects.toThrow();
    } finally {vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");}
  });
});
