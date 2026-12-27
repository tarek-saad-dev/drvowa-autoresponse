import { isAbsolute } from "node:path";
import { deleteMediaByBackend } from "./media-backend";
import { lockPrivacyStorage } from "./privacy-storage-lock";
import { query,sql,withTransaction } from "@/lib/db";
export const RETENTION_DAYS=[7,30,90,180,365] as const;
export type PurgeTarget={kind:"removed"}|{kind:"reset"}|{kind:"retention";days:number};
const scope=(businessId:string)=>[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}];
function filter(target:PurgeTarget){
 if(target.kind==="removed")return "EXISTS (SELECT 1 FROM dbo.TblWhatsAppRemovedContact r JOIN dbo.TblContact ct ON ct.BusinessID=r.BusinessID AND ct.PhoneNormalized=r.PhoneNormalized WHERE r.BusinessID=m.BusinessID AND ct.ContactID=m.ContactID)";
 if(target.kind==="reset")return "EXISTS (SELECT 1 FROM dbo.TblWhatsAppWorkspaceReset rr WHERE rr.BusinessID=m.BusinessID AND (m.IsHistorical=1 OR m.CreatedAtUtc<rr.ResetAtUtc OR COALESCE(m.ProviderTimestampUtc,m.ReceivedAtUtc)<rr.ResetAtUtc))";
 if(!RETENTION_DAYS.some(d=>d===target.days))throw Error("INVALID_RETENTION_DAYS");
 return "m.CreatedAtUtc<DATEADD(day,-@days,SYSUTCDATETIME())";
}
function parameters(businessId:string,target:PurgeTarget){return [...scope(businessId),{name:"days",type:sql.Int,value:target.kind==="retention"?target.days:0}];}
const base="m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL AND EXISTS (SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')";
const noActiveJob="NOT EXISTS (SELECT 1 FROM dbo.TblAiReplyJob j WHERE j.BusinessID=m.BusinessID AND j.ConversationID=m.ConversationID AND j.Status NOT IN(N'SENT',N'SKIPPED',N'FAILED',N'COALESCED'))";
export async function previewContentPurge(businessId:string,target:PurgeTarget){
 const result=await query<{Candidates:number;Eligible:number}>(`SELECT (SELECT COUNT(1) FROM dbo.TblMessage m WHERE ${base} AND ${filter(target)}) Candidates, (SELECT COUNT(1) FROM dbo.TblMessage m WHERE ${base} AND ${filter(target)} AND ${noActiveJob}) Eligible`,parameters(businessId,target));
 return {candidates:Number(result.recordset[0]?.Candidates??0),eligible:Number(result.recordset[0]?.Eligible??0)};
}
export async function getResetCleanupStatus(businessId:string){
 const [messages,files]=await Promise.all([
  previewContentPurge(businessId,{kind:"reset"}),
  query<{Pending:number;Deleted:number}>("SELECT COALESCE(SUM(CASE WHEN DeletedAtUtc IS NULL THEN 1 ELSE 0 END),0) Pending, COALESCE(SUM(CASE WHEN DeletedAtUtc IS NOT NULL THEN 1 ELSE 0 END),0) Deleted FROM dbo.TblWhatsAppMediaPurge WHERE BusinessID=@businessId",scope(businessId))
 ]);
 const pendingFiles=Number(files.recordset[0]?.Pending??0);
 return {pendingMessages:messages.candidates,eligibleMessages:messages.eligible,pendingFiles,deletedFiles:Number(files.recordset[0]?.Deleted??0),status:messages.candidates||pendingFiles?"PENDING" as const:"CONTENT_CLEANED" as const};
}
// General retention/removed maintenance remains offline-only.
export async function purgeContentBatch(businessId:string,target:PurgeTarget){
 if(process.env.DRVO_PRIVACY_OFFLINE_MAINTENANCE!=="true")throw Error("OFFLINE_MAINTENANCE_REQUIRED");
 return purgeBatch(businessId,target,false);
}
async function purgeBatch(businessId:string,target:PurgeTarget,online:boolean){
 return withTransaction(async trx=>{
 if(online)await lockPrivacyStorage(trx,businessId);
 // A user can disable or change retention while a worker is waiting for the lock.
 if(online&&target.kind==="retention"){
  const preference=await trx.query<{RetentionDays:number}>("SELECT RetentionDays FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@businessId AND AutomaticEnabledAtUtc IS NOT NULL",scope(businessId));
  if(preference.recordset[0]?.RetentionDays!==target.days||!automaticRetentionAvailable())return 0;
 }
 const result=await trx.query<{Purged:number}>(`
 DECLARE @ids TABLE(MessageID uniqueidentifier PRIMARY KEY);
 INSERT INTO @ids SELECT TOP(100) m.MessageID FROM dbo.TblMessage m WITH(UPDLOCK,HOLDLOCK)
 WHERE ${base} AND ${filter(target)} AND ${noActiveJob}
 ORDER BY m.CreatedAtUtc,m.MessageID;
 IF EXISTS(SELECT 1 FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID
 WHERE m.MediaStorageKey IS NOT NULL AND (m.MediaStorageBackend IS NOT NULL AND m.MediaStorageBackend<>N'LOCAL'))
 THROW 51001,'Unsupported media storage backend',1;
 IF EXISTS(SELECT 1 FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID
 WHERE m.MediaStorageKey IS NOT NULL AND (LEN(m.MediaStorageKey)<>64 OR m.MediaStorageKey COLLATE Latin1_General_100_BIN2 LIKE '%[^0-9a-f]%'))
 THROW 51000,'Unexpected media storage key',1;
 INSERT INTO dbo.TblWhatsAppMediaPurge(BusinessID,StorageKey,StorageBackend)
 SELECT DISTINCT m.BusinessID,m.MediaStorageKey,N'LOCAL' FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID
 WHERE m.BusinessID=@businessId AND m.MediaStorageKey IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WITH(UPDLOCK,HOLDLOCK) WHERE q.BusinessID=m.BusinessID AND q.StorageKey=m.MediaStorageKey);
 DELETE p FROM dbo.TblPulseAiAssessment p JOIN @ids i ON i.MessageID=p.MessageID WHERE p.BusinessID=@businessId;
 -- Conversation memory is derived from message content: purging any message
 -- of a conversation deletes its whole summary/slots (rebuilt lazily from
 -- what remains). Guarded so purge still runs before migration 117 lands.
 IF OBJECT_ID(N'dbo.TblConversationMemory',N'U') IS NOT NULL
  DELETE mem FROM dbo.TblConversationMemory mem JOIN dbo.TblMessage m ON m.BusinessID=mem.BusinessID AND m.ConversationID=mem.ConversationID JOIN @ids i ON i.MessageID=m.MessageID WHERE mem.BusinessID=@businessId;
 -- Customer facts are derived from message content too: purging any
 -- message of a contact hard-deletes that contact's facts + extraction
 -- watermark (explicit privacy erasure, not temporal invalidation).
 -- Guarded so purge still runs before migration 120 lands.
 IF OBJECT_ID(N'dbo.TblCustomerFact',N'U') IS NOT NULL
 BEGIN
  UPDATE f SET f.SupersededByID=NULL FROM dbo.TblCustomerFact f WHERE f.BusinessID=@businessId AND f.ContactID IN (SELECT m.ContactID FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID WHERE m.BusinessID=@businessId);
  DELETE f FROM dbo.TblCustomerFact f WHERE f.BusinessID=@businessId AND f.ContactID IN (SELECT m.ContactID FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID WHERE m.BusinessID=@businessId);
 END;
 IF OBJECT_ID(N'dbo.TblCustomerFactExtractionState',N'U') IS NOT NULL
  DELETE st FROM dbo.TblCustomerFactExtractionState st WHERE st.BusinessID=@businessId AND st.ContactID IN (SELECT m.ContactID FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID WHERE m.BusinessID=@businessId);
 -- Knowledge-gap events hold normalized question text derived from
 -- messages: purging a conversation deletes its gap events. Guarded so
 -- purge still runs before migration 121 lands.
 IF OBJECT_ID(N'dbo.TblKnowledgeGapEvent',N'U') IS NOT NULL
  DELETE g FROM dbo.TblKnowledgeGapEvent g JOIN dbo.TblMessage m ON m.BusinessID=g.BusinessID AND m.ConversationID=g.ConversationID JOIN @ids i ON i.MessageID=m.MessageID WHERE g.BusinessID=@businessId;
 DELETE p FROM dbo.TblPulseSignal p JOIN @ids i ON i.MessageID=p.MessageID WHERE p.BusinessID=@businessId;
 DELETE p FROM dbo.TblPulseMessageScan p JOIN @ids i ON i.MessageID=p.MessageID WHERE p.BusinessID=@businessId;
 UPDATE j SET GeneratedReplyText=NULL FROM dbo.TblAiReplyJob j JOIN @ids i ON i.MessageID=j.TriggerMessageID WHERE j.BusinessID=@businessId;
 UPDATE m SET TextContent=NULL,ContentType=N'UNKNOWN',MediaMimeType=NULL,MediaFileName=NULL,MediaSizeBytes=NULL,MediaStorageKey=NULL,MediaSha256=NULL,MediaStoredAtUtc=NULL,MediaStorageBackend=NULL,
 QuotedProviderMessageID=NULL,ActorName=NULL,PrivacyPurgedAtUtc=SYSUTCDATETIME()
 FROM dbo.TblMessage m JOIN @ids i ON i.MessageID=m.MessageID WHERE m.BusinessID=@businessId;
 SELECT COUNT(1) Purged FROM @ids;
 `,parameters(businessId,target));
 return Number(result.recordset[0]?.Purged??0);
 });
}
export async function deleteQueuedMedia(businessId:string,root:string){
 if(process.env.DRVO_PRIVACY_OFFLINE_MAINTENANCE!=="true")throw Error("OFFLINE_MAINTENANCE_REQUIRED");
 return deleteMediaBatch(businessId,root,false);
}
async function deleteMediaBatch(businessId:string,root:string,online:boolean){
 return withTransaction(async trx=>{
 if(online)await lockPrivacyStorage(trx,businessId);
 const result=await trx.query<{StorageKey:string;StorageBackend:string|null}>(`SELECT TOP(100) q.StorageKey,q.StorageBackend FROM dbo.TblWhatsAppMediaPurge q WHERE q.BusinessID=@businessId AND q.DeletedAtUtc IS NULL
 AND NOT EXISTS(SELECT 1 FROM dbo.TblMessage m WHERE m.MediaStorageKey=q.StorageKey) ORDER BY q.QueuedAtUtc`,scope(businessId));
 let deleted=0;
 for(const row of result.recordset){
  if(!/^[0-9a-f]{64}$/.test(row.StorageKey))throw Error("INVALID_MEDIA_KEY");
  await deleteMediaByBackend(root,row.StorageKey,row.StorageBackend);
  await trx.query("UPDATE dbo.TblWhatsAppMediaPurge SET DeletedAtUtc=SYSUTCDATETIME() WHERE BusinessID=@businessId AND StorageKey=@key AND DeletedAtUtc IS NULL",[...scope(businessId),{name:"key",type:sql.VarChar(64),value:row.StorageKey}]);
  deleted++;
 }
 return deleted;
 });
}
// Bound each maintenance run; a subsequent invocation safely resumes.
export async function drainResetCleanup(businessId:string,root:string,maxBatches=100){
 if(process.env.DRVO_PRIVACY_OFFLINE_MAINTENANCE!=="true")throw Error("OFFLINE_MAINTENANCE_REQUIRED");
 if(!Number.isInteger(maxBatches)||maxBatches<1||maxBatches>100)throw Error("INVALID_BATCH_LIMIT");
 let purged=0,deletedFiles=0,batches=0;
 for(;batches<maxBatches;batches++){
  const n=await purgeContentBatch(businessId,{kind:"reset"});
  const files=await deleteQueuedMedia(businessId,root);
  purged+=n;deletedFiles+=files;
  if(!n&&!files){batches++;break;}
 }
 return {purged,deletedFiles,batches,remaining:await getResetCleanupStatus(businessId)};
}
// Separate owner-authorized reset worker.
export async function runNextResetCleanup(){
 if(process.env.DRVO_PRIVACY_RESET_CLEANUP_ENABLED!=="true")return null;
 const root=process.env.DRVO_MEDIA_STORAGE_DIR;
 if(!root||!isAbsolute(root))throw Error("EXPLICIT_ABSOLUTE_MEDIA_DIRECTORY_REQUIRED");
 const next=await query<{BusinessID:string}>(`SELECT TOP(1) rr.BusinessID FROM dbo.TblWhatsAppWorkspaceReset rr
 WHERE (rr.CleanupAttemptAtUtc IS NULL OR rr.CleanupAttemptAtUtc<DATEADD(second,-30,SYSUTCDATETIME()))
 AND (EXISTS(SELECT 1 FROM dbo.TblMessage m WHERE m.BusinessID=rr.BusinessID AND m.PrivacyPurgedAtUtc IS NULL
 AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
 AND (m.IsHistorical=1 OR m.CreatedAtUtc<rr.ResetAtUtc OR COALESCE(m.ProviderTimestampUtc,m.ReceivedAtUtc)<rr.ResetAtUtc))
 OR EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WHERE q.BusinessID=rr.BusinessID AND q.DeletedAtUtc IS NULL))
 ORDER BY rr.CleanupAttemptAtUtc,rr.ResetAtUtc,rr.BusinessID`);
 const businessId=next.recordset[0]?.BusinessID;if(!businessId)return null;
 await query("UPDATE dbo.TblWhatsAppWorkspaceReset SET CleanupAttemptAtUtc=SYSUTCDATETIME() WHERE BusinessID=@businessId",scope(businessId));
 const purged=await purgeBatch(businessId,{kind:"reset"},true);
 const deletedFiles=await deleteMediaBatch(businessId,root,true);
 return {purged,deletedFiles};
}
export async function getRetentionPreference(businessId:string){
 const r=await query<{RetentionDays:number|null}>("SELECT RetentionDays FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@businessId",scope(businessId));
 return r.recordset[0]?.RetentionDays??null;
}
export function automaticRetentionAvailable(){
 const root=process.env.DRVO_MEDIA_STORAGE_DIR;
 return process.env.DRVO_PRIVACY_RETENTION_ENABLED==="true"&&Boolean(root&&isAbsolute(root));
}
export async function getRetentionSettings(businessId:string){
 const r=await query<{RetentionDays:number|null;AutomaticEnabledAtUtc:Date|null;CleanupAttemptAtUtc:Date|null}>("SELECT RetentionDays,AutomaticEnabledAtUtc,CleanupAttemptAtUtc FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@businessId",scope(businessId));
 const row=r.recordset[0],days=row?.RetentionDays??null;
 return {days,automatic:Boolean(days&&row?.AutomaticEnabledAtUtc),available:automaticRetentionAvailable(),enabledAt:row?.AutomaticEnabledAtUtc?.toISOString()??null,lastAttemptAt:row?.CleanupAttemptAtUtc?.toISOString()??null,preview:days===null?null:await previewContentPurge(businessId,{kind:"retention",days})};
}
export async function runNextRetentionCleanup(){
 if(!automaticRetentionAvailable())return null;
 const root=process.env.DRVO_MEDIA_STORAGE_DIR!;
 const next=await query<{BusinessID:string;RetentionDays:number|null;AutomaticEnabledAtUtc:Date|null}>(`SELECT TOP(1) p.BusinessID,p.RetentionDays,p.AutomaticEnabledAtUtc FROM dbo.TblWhatsAppRetentionPreference p
 WHERE (p.CleanupAttemptAtUtc IS NULL OR p.CleanupAttemptAtUtc<DATEADD(second,-30,SYSUTCDATETIME()))
 AND ((p.AutomaticEnabledAtUtc IS NOT NULL AND p.RetentionDays IS NOT NULL AND EXISTS(
 SELECT 1 FROM dbo.TblMessage m WHERE m.BusinessID=p.BusinessID AND m.PrivacyPurgedAtUtc IS NULL
 AND m.CreatedAtUtc<DATEADD(day,-p.RetentionDays,SYSUTCDATETIME())
 AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')))
 OR EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WHERE q.BusinessID=p.BusinessID AND q.DeletedAtUtc IS NULL))
 ORDER BY p.CleanupAttemptAtUtc,p.BusinessID`);
 const row=next.recordset[0];if(!row)return null;
 await query("UPDATE dbo.TblWhatsAppRetentionPreference SET CleanupAttemptAtUtc=SYSUTCDATETIME() WHERE BusinessID=@businessId",scope(row.BusinessID));
 const purged=row.AutomaticEnabledAtUtc&&row.RetentionDays!==null?await purgeBatch(row.BusinessID,{kind:"retention",days:row.RetentionDays},true):0;
 // Already-queued files were authorized before the owner disabled retention.
 const deletedFiles=await deleteMediaBatch(row.BusinessID,root,true);
 return {purged,deletedFiles};
}
export async function saveRetentionPreference(businessId:string,days:number|null,automatic=false){
 if(days!==null&&!RETENTION_DAYS.some(d=>d===days))throw Error("INVALID_RETENTION_DAYS");
 if(automatic&&(days===null||!automaticRetentionAvailable()))throw Error("AUTOMATIC_RETENTION_UNAVAILABLE");
 await withTransaction(async trx=>{
  await lockPrivacyStorage(trx,businessId);
  await trx.execute("MERGE dbo.TblWhatsAppRetentionPreference WITH(HOLDLOCK) AS t USING(SELECT @businessId AS BusinessID) s ON t.BusinessID=s.BusinessID WHEN MATCHED THEN UPDATE SET RetentionDays=@days,AutomaticEnabledAtUtc=CASE WHEN @automatic=1 THEN SYSUTCDATETIME() ELSE NULL END,CleanupAttemptAtUtc=NULL,UpdatedAtUtc=SYSUTCDATETIME() WHEN NOT MATCHED THEN INSERT(BusinessID,RetentionDays,AutomaticEnabledAtUtc) VALUES(@businessId,@days,CASE WHEN @automatic=1 THEN SYSUTCDATETIME() ELSE NULL END);",[...scope(businessId),{name:"days",type:sql.Int,value:days},{name:"automatic",type:sql.Bit,value:automatic}]);
 });
 return days;
}
