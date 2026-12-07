import {randomUUID} from "node:crypto";
import {afterAll,describe,expect,it} from "vitest";
import {closePool,query,sql} from "@/lib/db";
import {getIndependentRetentionPlan,saveIndependentRetentionPlan,previewSavedPlanPreflight} from "@/modules/messaging/independent-retention-plan";
import {previewExpirationBatch} from "@/modules/messaging/expiration-batch-preview";
const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&/test|isolated/i.test(process.env.DB_NAME??"");
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
async function seed(){
 const business=randomUUID(),channel=randomUUID(),contact=randomUUID(),conversation=randomUUID(),message=randomUUID();
 await query(`INSERT INTO dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
 VALUES(@business,N'Retention synthetic',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
 INSERT INTO dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,Status,IsActive)
 VALUES(@channel,@business,N'WHATSAPP',N'BAILEYS',N'ACTIVE',1);
 INSERT INTO dbo.TblContact(ContactID,BusinessID,ChannelConnectionID,ExternalContactKey,PhoneNormalized)
 VALUES(@contact,@business,@channel,N'fixture@s.whatsapp.net',N'201001234567');
 INSERT INTO dbo.TblConversation(ConversationID,BusinessID,ChannelConnectionID,ContactID)
 VALUES(@conversation,@business,@channel,@contact);
 INSERT INTO dbo.TblMessage(MessageID,BusinessID,ConversationID,ChannelConnectionID,ContactID,Direction,Provider,ProviderMessageID,ContentType,TextContent,ReceivedAtUtc,CreatedAtUtc)
 VALUES(@message,@business,@conversation,@channel,@contact,N'INBOUND',N'baileys',@provider,N'TEXT',N'fixture',SYSUTCDATETIME(),DATEADD(day,-40,SYSUTCDATETIME()));`,[
 ...Object.entries({business,channel,contact,conversation,message}).map(([name,value])=>uuid(name,value)),
 {name:"slug",type:sql.NVarChar(100),value:"retention-"+business},{name:"provider",type:sql.NVarChar(256),value:"fixture-"+message}]);
 return {business,message};
}
describe.runIf(isolated)("independent retention plan real SQL",()=>{
 afterAll(()=>closePool());
 it("persists independent plans without touching legacy consent or another tenant, and preflight is read-only",async()=>{
  const a=await seed(),b=await seed();
  expect(await getIndependentRetentionPlan(a.business)).toMatchObject({textDays:null,mediaDays:null,automatic:false});
  await query("INSERT INTO dbo.TblWhatsAppRetentionPreference(BusinessID,RetentionDays,AutomaticEnabledAtUtc) VALUES(@business,180,SYSUTCDATETIME())",[uuid("business",a.business)]);
  expect(await saveIndependentRetentionPlan(a.business,{textDays:30,mediaDays:90})).toMatchObject({textDays:30,mediaDays:90,legacyAutomaticConfigured:true,automatic:false});
  expect(await getIndependentRetentionPlan(b.business)).toMatchObject({textDays:null,mediaDays:null,automatic:false});
  expect(await previewSavedPlanPreflight(a.business)).toMatchObject({preflight:{textCandidates:1,mediaCandidates:0,textBlockedByAi:0,activationAllowed:false}});
  const legacy=await query<{RetentionDays:number;AutomaticEnabledAtUtc:Date}>("SELECT RetentionDays,AutomaticEnabledAtUtc FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@business",[uuid("business",a.business)]);
  expect(legacy.recordset[0].RetentionDays).toBe(180);expect(legacy.recordset[0].AutomaticEnabledAtUtc).toBeTruthy();
  expect(await saveIndependentRetentionPlan(a.business,{textDays:null,mediaDays:7})).toMatchObject({textDays:null,mediaDays:7,legacyAutomaticConfigured:true});
  const msg=await query<{TextContent:string;PrivacyPurgedAtUtc:Date|null}>("SELECT TextContent,PrivacyPurgedAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(msg.recordset[0]).toEqual({TextContent:"fixture",PrivacyPurgedAtUtc:null});
  expect(await saveIndependentRetentionPlan(b.business,{textDays:90,mediaDays:30})).toMatchObject({textDays:90,mediaDays:30,legacyAutomaticConfigured:false});
 },30000);

 it("previews bounded expiration and blocks unresolved outbound and shared media without mutation",async()=>{
  const a=await seed(),b=await seed();
  expect(await previewExpirationBatch(a.business)).toMatchObject({sampledRows:0,authorizedRows:0,activationAllowed:false});
  await saveIndependentRetentionPlan(a.business,{textDays:30,mediaDays:30});
  await query("UPDATE dbo.TblMessage SET Direction=N'OUTBOUND',MediaStorageKey=@key,MediaSizeBytes=8 WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message),{name:"key",type:sql.NVarChar(128),value:"a".repeat(64)}]);
  await query("UPDATE dbo.TblMessage SET MediaStorageKey=@key,MediaSizeBytes=8 WHERE BusinessID=@business AND MessageID=@message",[uuid("business",b.business),uuid("message",b.message),{name:"key",type:sql.NVarChar(128),value:"a".repeat(64)}]);
  expect(await previewExpirationBatch(a.business)).toMatchObject({sampledRows:1,textCandidates:1,mediaCandidates:1,unresolvedOutboundRows:1,sharedMediaRows:1,blockedRows:1,authorizedRows:0,activationAllowed:false});
  expect(await previewExpirationBatch(b.business)).toMatchObject({sampledRows:0});
  const retained=await query<{TextContent:string;MediaStorageKey:string;PrivacyPurgedAtUtc:Date|null}>("SELECT TextContent,MediaStorageKey,PrivacyPurgedAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(retained.recordset[0]).toEqual({TextContent:"fixture",MediaStorageKey:"a".repeat(64),PrivacyPurgedAtUtc:null});
 },30000);
});
