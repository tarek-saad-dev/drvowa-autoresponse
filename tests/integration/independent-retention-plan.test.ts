import {randomUUID} from "node:crypto";
import {afterAll,describe,expect,it} from "vitest";
import {closePool,query,sql} from "@/lib/db";
import {getIndependentRetentionPlan,saveIndependentRetentionPlan,previewSavedPlanPreflight} from "@/modules/messaging/independent-retention-plan";
import {changeRetentionIntent} from "@/modules/messaging/independent-retention-intent";
import {rehearseIndependentExpiry} from "./helpers/rehearse-independent-expiry";
import {listStorageDirectory} from "@/modules/platform-admin/storage-directory";
import {getTenantStorageUsage,setTenantStorageBudget} from "@/modules/messaging/tenant-storage-usage";
import {recordOutboundReceipts} from "@/modules/messaging/outbound-receipts";
import {listMessagesForConversation} from "@/modules/messaging/repository";
import {planMediaMigrationBatch} from "@/modules/messaging/media-migration-plan";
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
 return {business,message,channel,contact,conversation};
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
  await query("INSERT INTO dbo.TblWhatsAppMediaPurge(BusinessID,StorageKey,StorageBackend) VALUES(@business,@key,N'LOCAL')",[uuid("business",b.business),{name:"key",type:sql.NVarChar(128),value:"a".repeat(64)}]);
  expect(await previewExpirationBatch(a.business)).toMatchObject({queuedMediaRows:1,blockedRows:1,authorizedRows:0});
  const queued=await query<{DeletedAtUtc:Date|null}>("SELECT DeletedAtUtc FROM dbo.TblWhatsAppMediaPurge WHERE BusinessID=@business AND StorageKey=@key",[uuid("business",b.business),{name:"key",type:sql.NVarChar(128),value:"a".repeat(64)}]);
  expect(queued.recordset[0].DeletedAtUtc).toBeNull();
  const retained=await query<{TextContent:string;MediaStorageKey:string;PrivacyPurgedAtUtc:Date|null}>("SELECT TextContent,MediaStorageKey,PrivacyPurgedAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(retained.recordset[0]).toEqual({TextContent:"fixture",MediaStorageKey:"a".repeat(64),PrivacyPurgedAtUtc:null});
 },30000);

 it("fences staged intent by current owner, version, tenant and legacy policy",async()=>{
  const a=await seed(),b=await seed(),owner=randomUUID(),member=randomUUID();
  for(const user of [owner,member]){
   await query("INSERT INTO dbo.TblUser(UserID,Email,PasswordHash,FullName,Status) VALUES(@user,@email,N'synthetic',N'Fixture',N'ACTIVE')",[uuid("user",user),{name:"email",type:sql.NVarChar(320),value:user+"@example.invalid"}]);
  }
  await query("INSERT INTO dbo.TblBusinessMember(BusinessID,UserID,Role,Status) VALUES(@business,@owner,N'OWNER',N'ACTIVE'),(@business,@member,N'MEMBER',N'ACTIVE')",[uuid("business",a.business),uuid("owner",owner),uuid("member",member)]);
  const first=await saveIndependentRetentionPlan(a.business,{textDays:30,mediaDays:90});
  const confirm={action:"RECORD_INTENT" as const,policyVersion:first.policyVersion!,acknowledgement:"FUTURE_EXPIRATION_NOT_ACTIVE" as const};
  await expect(changeRetentionIntent(a.business,member,confirm)).rejects.toThrow("Owner membership required");
  await expect(changeRetentionIntent(b.business,owner,confirm)).rejects.toThrow("Owner membership required");
  expect(await changeRetentionIntent(a.business,owner,confirm)).toMatchObject({intentState:"RECORDED_NOT_ACTIVE",automatic:false,activationAllowed:false});
  await expect(changeRetentionIntent(a.business,owner,confirm)).rejects.toThrow("RETENTION_INTENT_ALREADY_RECORDED");
  const revoked=await changeRetentionIntent(a.business,owner,{action:"REVOKE_INTENT",policyVersion:first.policyVersion!});
  expect(revoked.intentState).toBe("NOT_RECORDED");expect(revoked.policyVersion).not.toBe(first.policyVersion);
  await expect(changeRetentionIntent(a.business,owner,confirm)).rejects.toThrow("RETENTION_POLICY_CHANGED");
  await changeRetentionIntent(a.business,owner,{...confirm,policyVersion:revoked.policyVersion!});
  const saved=await saveIndependentRetentionPlan(a.business,{textDays:90,mediaDays:90});
  expect(saved.intentState).toBe("NOT_RECORDED");expect(saved.policyVersion).not.toBe(revoked.policyVersion);
  await query("UPDATE dbo.TblWhatsAppRetentionPreference SET RetentionDays=180,AutomaticEnabledAtUtc=SYSUTCDATETIME() WHERE BusinessID=@business",[uuid("business",a.business)]);
  await expect(changeRetentionIntent(a.business,owner,{...confirm,policyVersion:saved.policyVersion!})).rejects.toThrow("RETENTION_INTENT_UNAVAILABLE");
  expect(await previewExpirationBatch(a.business)).toMatchObject({authorizedRows:0,activationAllowed:false});
  const msg=await query<{TextContent:string}>("SELECT TextContent FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(msg.recordset[0].TextContent).toBe("fixture");
 },30000);

 it.runIf(process.env.GITHUB_ACTIONS==="true"&&process.env.DB_NAME==="billing_test_ci")("rehearses independent expiry on synthetic SQL, preserves the other content type and fences reattachment",async()=>{
  const a=await seed(),b=await seed(),owner=randomUUID(),key="b".repeat(64);
  await query("INSERT INTO dbo.TblUser(UserID,Email,PasswordHash,FullName,Status) VALUES(@user,@email,N'synthetic',N'Fixture',N'ACTIVE')",[uuid("user",owner),{name:"email",type:sql.NVarChar(320),value:owner+"@example.invalid"}]);
  await query("INSERT INTO dbo.TblBusinessMember(BusinessID,UserID,Role,Status) VALUES(@business,@user,N'OWNER',N'ACTIVE')",[uuid("business",a.business),uuid("user",owner)]);
  await query("UPDATE dbo.TblMessage SET MediaStorageKey=@key,MediaSizeBytes=8,MediaStorageBackend=N'LOCAL' WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message),{name:"key",type:sql.NVarChar(128),value:key}]);
  const plan=await saveIndependentRetentionPlan(a.business,{textDays:30,mediaDays:90});
  await changeRetentionIntent(a.business,owner,{action:"RECORD_INTENT",policyVersion:plan.policyVersion!,acknowledgement:"FUTURE_EXPIRATION_NOT_ACTIVE"});
  expect(await rehearseIndependentExpiry(a.business,plan.policyVersion!)).toEqual({TextExpired:1,MediaExpired:0,Queued:0});
  const scope=[uuid("business",a.business),uuid("message",a.message)];
  const select="SELECT TextContent,TextExpiredAtUtc,MediaStorageKey,MediaExpiredAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message";
  let row=(await query(select,scope)).recordset[0];
  expect(row).toMatchObject({TextContent:null,MediaStorageKey:key,MediaExpiredAtUtc:null});expect(row.TextExpiredAtUtc).toBeTruthy();
  await expect(query("UPDATE dbo.TblMessage SET TextContent=N'replayed' WHERE BusinessID=@business AND MessageID=@message",scope)).rejects.toThrow();
  const next=await saveIndependentRetentionPlan(a.business,{textDays:null,mediaDays:30});
  await expect(rehearseIndependentExpiry(a.business,plan.policyVersion!)).rejects.toThrow();
  await changeRetentionIntent(a.business,owner,{action:"RECORD_INTENT",policyVersion:next.policyVersion!,acknowledgement:"FUTURE_EXPIRATION_NOT_ACTIVE"});
  expect(await rehearseIndependentExpiry(a.business,next.policyVersion!)).toEqual({TextExpired:0,MediaExpired:1,Queued:1});
  expect(await rehearseIndependentExpiry(a.business,next.policyVersion!)).toEqual({TextExpired:0,MediaExpired:0,Queued:0});
  row=(await query(select,scope)).recordset[0];expect(row.MediaExpiredAtUtc).toBeTruthy();expect(row.MediaStorageKey).toBeNull();
  await expect(query("UPDATE dbo.TblMessage SET MediaFileName=N'replayed' WHERE BusinessID=@business AND MessageID=@message",scope)).rejects.toThrow();
  const queued=await query("SELECT StorageKey,StorageBackend,DeletedAtUtc FROM dbo.TblWhatsAppMediaPurge WHERE BusinessID=@business",[uuid("business",a.business)]);
  expect(queued.recordset).toEqual([{StorageKey:key,StorageBackend:"LOCAL",DeletedAtUtc:null}]);
  expect((await query(select,[uuid("business",b.business),uuid("message",b.message)])).recordset[0].TextContent).toBe("fixture");
 },30000);

 it("accounts per tenant and persists an audited advisory budget without changing retention",async()=>{
  const a=await seed(),b=await seed(),actor=randomUUID();
  await query("INSERT INTO dbo.TblUser(UserID,Email,PasswordHash,FullName,Status) VALUES(@user,@email,N'synthetic',N'Fixture',N'ACTIVE')",[uuid("user",actor),{name:"email",type:sql.NVarChar(320),value:actor+"@example.invalid"}]);
  await query("UPDATE dbo.TblMessage SET MediaStorageKey=@key,MediaSizeBytes=128 WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message),{name:"key",type:sql.NVarChar(128),value:"c".repeat(64)}]);
  await saveIndependentRetentionPlan(a.business,{textDays:30,mediaDays:90});
  expect(await getTenantStorageUsage(a.business)).toMatchObject({budgetGiB:null,messageRows:1,textBytes:14,mediaRows:1,declaredMediaBytes:128,knownBytes:142,enforced:false});
  expect(await setTenantStorageBudget(a.business,actor,5,"Synthetic advisory budget")).toMatchObject({budgetGiB:5,enforced:false});
  expect(await getTenantStorageUsage(a.business)).toMatchObject({budgetGiB:5,assessment:{state:"BELOW_WARNING"},physicalUsageVerified:false});
  expect(await getTenantStorageUsage(b.business)).toMatchObject({budgetGiB:null,mediaRows:0,declaredMediaBytes:0});
  expect(await getIndependentRetentionPlan(a.business)).toMatchObject({textDays:30,mediaDays:90,automatic:false});
  const directory=await listStorageDirectory({search:"retention-"+a.business});
  expect(directory.items).toEqual([expect.objectContaining({businessId:a.business,budgetGiB:5})]);
  await expect(setTenantStorageBudget(a.business,actor,10,"Stale edit",1)).rejects.toThrow("STORAGE_BUDGET_CHANGED");
  expect(await getTenantStorageUsage(a.business)).toMatchObject({budgetGiB:5});
  await setTenantStorageBudget(a.business,actor,null,"Synthetic clear",5);
  expect(await getTenantStorageUsage(a.business)).toMatchObject({budgetGiB:null,knownBytes:142});
 },30000);

 it.runIf(process.env.GITHUB_ACTIONS==="true"&&process.env.DB_NAME==="billing_test_ci")("measures bounded storage reads against 10,000 synthetic message rows",async()=>{
  const a=await seed(),b=await seed();
  for(const d of [a,b]){
   // CI-only fixture; no real message content, storage files or runtime calls.
   await query(`
    IF DB_NAME()<>N'billing_test_ci' THROW 51013,'Synthetic database required',1;
    WITH Numbers AS (
      SELECT TOP(5000) ROW_NUMBER() OVER(ORDER BY x.n,y.n,z.n,w.n) n
      FROM (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) x(n)
      CROSS JOIN (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) y(n)
      CROSS JOIN (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) z(n)
      CROSS JOIN (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) w(n)
    )
    INSERT INTO dbo.TblMessage(BusinessID,ConversationID,ChannelConnectionID,ContactID,Direction,Provider,ProviderMessageID,ContentType,TextContent,ReceivedAtUtc,CreatedAtUtc,MediaStorageKey,MediaSizeBytes,MediaStorageBackend)
    SELECT @business,@conversation,@channel,@contact,N'INBOUND',N'baileys',N'bench-'+CONVERT(nvarchar(20),n),N'TEXT',N'fixture',
      SYSUTCDATETIME(),DATEADD(day,-40,SYSUTCDATETIME()),
      CASE WHEN n%4=0 THEN LOWER(CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(nvarchar(36),@business)+N':'+CONVERT(nvarchar(20),n)),2)) END,
      CASE WHEN n%4=0 THEN 128 END,CASE WHEN n%4=0 THEN N'LOCAL' END
    FROM Numbers OPTION(MAXDOP 1);`,[uuid("business",d.business),uuid("conversation",d.conversation),uuid("channel",d.channel),uuid("contact",d.contact)]);
   await saveIndependentRetentionPlan(d.business,{textDays:30,mediaDays:30});
  }
  const timings:{usageMs:number[];expiryMs:number[]}={usageMs:[],expiryMs:[]};
  for(let run=0;run<5;run++){
   const start=performance.now();const usage=await getTenantStorageUsage(a.business);timings.usageMs.push(performance.now()-start);
   expect(usage).toMatchObject({messageRows:5001,textBytes:70014,mediaRows:1250,declaredMediaBytes:160000,knownBytes:230014,enforced:false});
   const next=performance.now();const preview=await previewExpirationBatch(a.business);timings.expiryMs.push(performance.now()-next);
   expect(preview).toMatchObject({sampledRows:100,moreCandidates:true,textCandidates:100,authorizedRows:0,activationAllowed:false});
  }
  const summary=(values:number[])=>{const sorted=[...values].sort((a,b)=>a-b);return {firstMs:Math.round(values[0]),medianMs:Math.round(sorted[2]),maxMs:Math.round(sorted[4])};};
  // Report client-observed latency only; not CPU, execution plans, or production SLO.
  console.info("[data-core-scale-ci]",JSON.stringify({syntheticRows:10002,measuredTenantRows:5001,runs:5,usage:summary(timings.usageMs),expiry:summary(timings.expiryMs)}));
  expect((await getTenantStorageUsage(b.business)).messageRows).toBe(5001);
 },60000);

 it("persists exact positive V7 delivery proof and keeps other tenant, hidden and inbound rows unchanged",async()=>{
  const a=await seed(),b=await seed(),c=await seed();
  const account="wa_test_"+a.business,other="wa_test_"+b.business,inbound="wa_test_"+c.business;
  const id="receipt-"+a.message;
  for(const [d,key,direction] of [[a,account,"OUTBOUND"],[b,other,"OUTBOUND"],[c,inbound,"INBOUND"]] as const){
   await query("UPDATE dbo.TblChannelConnection SET ExternalAccountKey=@key,RuntimeEngine=N'BAILEYS_V7' WHERE BusinessID=@business AND ChannelConnectionID=@channel",[
    uuid("business",d.business),uuid("channel",d.channel),{name:"key",type:sql.NVarChar(64),value:key}]);
   await query("UPDATE dbo.TblMessage SET Direction=@direction,ProviderMessageID=@id WHERE BusinessID=@business AND MessageID=@message",[
    uuid("business",d.business),uuid("message",d.message),{name:"id",type:sql.NVarChar(256),value:id},{name:"direction",type:sql.NVarChar(16),value:direction}]);
  }
  const now=Date.now(),at=new Date(now-3000).toISOString();
  const batch=(accountKey:string,providerMessageId:string,observedAt=at)=>({accountKey,records:[{providerMessageId,observedAt}]});
  expect(await recordOutboundReceipts(batch(account,id.toUpperCase()),now)).toEqual({acceptedIds:[]});
  expect(await recordOutboundReceipts(batch(account,id+" "),now)).toEqual({acceptedIds:[]});
  expect(await recordOutboundReceipts(batch(inbound,id),now)).toEqual({acceptedIds:[]});
  expect(await recordOutboundReceipts(batch(account,id),now)).toEqual({acceptedIds:[id]});
  expect(await recordOutboundReceipts(batch(account,id,new Date(now).toISOString()),now)).toEqual({acceptedIds:[id]});
  const evidence=await query<{OutboundDeliveredAtUtc:Date|null}>("SELECT OutboundDeliveredAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(evidence.recordset[0].OutboundDeliveredAtUtc?.toISOString()).toBe(at);
  expect((await listMessagesForConversation({businessId:a.business,conversationId:a.conversation})).find(m=>m.providerMessageId===id)).toMatchObject({deliveryEvidence:"DELIVERED"});
  for(const d of [b,c]){
   const row=await query<{OutboundDeliveredAtUtc:Date|null}>("SELECT OutboundDeliveredAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",d.business),uuid("message",d.message)]);
   expect(row.recordset[0].OutboundDeliveredAtUtc).toBeNull();
  }
  await query("INSERT INTO dbo.TblWhatsAppRemovedContact(BusinessID,PhoneNormalized) VALUES(@business,N'201001234567')",[uuid("business",b.business)]);
  expect(await recordOutboundReceipts(batch(other,id),now)).toEqual({acceptedIds:[]});
 },30000);

 it("plans only verified local media, skips legacy checksum gaps and isolates tenant scope",async()=>{
  const a=await seed(),b=await seed();
  const k=a.message.replace(/-/g,"").repeat(2);
  await query("UPDATE dbo.TblMessage SET MediaStorageKey=@key,MediaSizeBytes=8,MediaStorageBackend=N'LOCAL' WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message),{name:"key",type:sql.NVarChar(128),value:k}]);
  expect(await planMediaMigrationBatch(a.business)).toMatchObject({sampledRows:1,counts:{EVIDENCE_MISSING:1},candidates:[],copyAuthorized:false});
  expect(await planMediaMigrationBatch(b.business)).toMatchObject({sampledRows:0,candidates:[]});
  await query("UPDATE dbo.TblMessage SET MediaSha256=HASHBYTES('SHA2_256',N'fixture'),MediaStoredAtUtc=SYSUTCDATETIME() WHERE BusinessID=@business AND MessageID=@message",[uuid("business",a.business),uuid("message",a.message)]);
  expect(await planMediaMigrationBatch(a.business)).toMatchObject({counts:{CANDIDATE_ONLY:1},candidates:[{messageId:a.message,key:k,size:8}],manifestSwitchAuthorized:false,sourceDeleteAuthorized:false});
  expect(await planMediaMigrationBatch(a.business,a.message)).toMatchObject({sampledRows:0});
  await query("INSERT INTO dbo.TblWhatsAppMediaPurge(BusinessID,StorageKey,StorageBackend) VALUES(@business,@key,N'LOCAL')",[uuid("business",b.business),{name:"key",type:sql.NVarChar(128),value:k}]);
  expect(await planMediaMigrationBatch(a.business)).toMatchObject({counts:{REFERENCE_CONFLICT:1},candidates:[]});
  const saved=await query<{MediaStorageBackend:string;MediaStorageKey:string}>("SELECT MediaStorageBackend,MediaStorageKey FROM dbo.TblMessage WHERE MessageID=@message AND BusinessID=@business",[uuid("message",a.message),uuid("business",a.business)]);
  expect(saved.recordset[0]).toEqual({MediaStorageBackend:"LOCAL",MediaStorageKey:k});
 },30000);
});
