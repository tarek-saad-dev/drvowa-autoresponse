// Synthetic SQL integration fixture ONLY. No production import, API, CLI or worker.
// Explicit isolation guards plus a scoped synthetic tenant and version are required.
import {sql,withTransaction} from "@/lib/db";
import {lockPrivacyStorage} from "@/modules/messaging/privacy-storage-lock";
export async function rehearseIndependentExpiry(businessId:string,policyVersion:string){
 if(process.env.DRVO_TEST_ISOLATED_DB!=="1"||process.env.DB_NAME!=="billing_test_ci"||
   !["localhost","127.0.0.1"].includes(process.env.DB_SERVER??"")||process.env.GITHUB_ACTIONS!=="true")
   throw Error("SYNTHETIC_EXPIRY_ONLY");
 return withTransaction(async trx=>{
  await lockPrivacyStorage(trx,businessId);
  const result=await trx.query<{TextExpired:number;MediaExpired:number;Queued:number}>(`
 IF DB_NAME()<>N'billing_test_ci' THROW 51010,'Synthetic database required',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.TblBusiness b WHERE b.BusinessID=@businessId AND b.Slug=N'retention-'+CONVERT(nvarchar(36),@businessId) AND b.Name=N'Retention synthetic')
   THROW 51011,'Synthetic tenant required',1;
 DECLARE @textDays int,@mediaDays int,@now datetime2=SYSUTCDATETIME();
 SELECT @textDays=p.PlannedTextDays,@mediaDays=p.PlannedMediaDays
 FROM dbo.TblWhatsAppRetentionPreference p WITH(UPDLOCK,HOLDLOCK)
 WHERE p.BusinessID=@businessId AND p.IndependentPolicyVersion=@version AND p.IndependentIntentAtUtc IS NOT NULL
   AND p.AutomaticEnabledAtUtc IS NULL
   AND EXISTS(SELECT 1 FROM dbo.TblBusinessMember bm WITH(HOLDLOCK) JOIN dbo.TblUser u WITH(HOLDLOCK) ON u.UserID=bm.UserID
     WHERE bm.BusinessID=p.BusinessID AND bm.UserID=p.IndependentIntentByUserID AND bm.Role=N'OWNER' AND bm.Status=N'ACTIVE' AND u.Status=N'ACTIVE');
 IF @textDays IS NULL AND @mediaDays IS NULL THROW 51012,'Policy unavailable',1;
 DECLARE @batch TABLE(MessageID uniqueidentifier PRIMARY KEY,TextDue bit NOT NULL,MediaDue bit NOT NULL,StorageKey varchar(64) NULL);
 INSERT INTO @batch
 SELECT TOP(100) m.MessageID,
   CASE WHEN @textDays IS NOT NULL AND m.TextExpiredAtUtc IS NULL AND DATALENGTH(m.TextContent)>0 AND age.AgeAt<DATEADD(day,-@textDays,@now) THEN 1 ELSE 0 END,
   CASE WHEN @mediaDays IS NOT NULL AND m.MediaExpiredAtUtc IS NULL AND m.MediaStorageKey IS NOT NULL AND age.AgeAt<DATEADD(day,-@mediaDays,@now) THEN 1 ELSE 0 END,
   m.MediaStorageKey
 FROM dbo.TblMessage m WITH(UPDLOCK,HOLDLOCK)
 CROSS APPLY (SELECT CASE WHEN m.IsHistorical=1 AND m.ProviderTimestampUtc IS NOT NULL AND m.ProviderTimestampUtc<=m.CreatedAtUtc THEN m.ProviderTimestampUtc ELSE m.CreatedAtUtc END AgeAt) age
 WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL AND m.Direction=N'INBOUND'
 AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
 AND ((@textDays IS NOT NULL AND m.TextExpiredAtUtc IS NULL AND DATALENGTH(m.TextContent)>0 AND age.AgeAt<DATEADD(day,-@textDays,@now))
   OR (@mediaDays IS NOT NULL AND m.MediaExpiredAtUtc IS NULL AND m.MediaStorageKey IS NOT NULL AND age.AgeAt<DATEADD(day,-@mediaDays,@now)))
 -- Conservative: block every known derived or unresolved dependency, including completed AI jobs.
 AND NOT EXISTS(SELECT 1 FROM dbo.TblAiReplyJob j WITH(HOLDLOCK) WHERE j.BusinessID=m.BusinessID AND j.ConversationID=m.ConversationID
   AND (j.TriggerMessageID=m.MessageID OR j.Status NOT IN(N'SENT',N'SKIPPED',N'FAILED',N'COALESCED')))
 AND NOT EXISTS(SELECT 1 FROM dbo.TblHumanEscalation e WITH(HOLDLOCK) WHERE e.BusinessID=m.BusinessID AND e.ConversationID=m.ConversationID
   AND (e.ResolvedAtUtc IS NULL OR e.NotificationStatus IN(N'PENDING',N'SENDING',N'UNKNOWN')))
 AND NOT EXISTS(SELECT 1 FROM dbo.TblUsageReservation u WITH(HOLDLOCK) WHERE u.BusinessID=m.BusinessID AND u.EventType=N'WHATSAPP_OUTBOUND_MESSAGE' AND u.State IN(N'RESERVED',N'UNCERTAIN'))
 AND NOT EXISTS(SELECT 1 FROM dbo.TblPulseMessageScan s WITH(HOLDLOCK) WHERE s.MessageID=m.MessageID)
 AND NOT EXISTS(SELECT 1 FROM dbo.TblPulseSignal s WITH(HOLDLOCK) WHERE s.MessageID=m.MessageID)
 AND NOT EXISTS(SELECT 1 FROM dbo.TblPulseAiAssessment s WITH(HOLDLOCK) WHERE s.MessageID=m.MessageID)
 AND (m.MediaStorageKey IS NULL OR (LEN(m.MediaStorageKey)=64 AND m.MediaStorageKey COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'
   AND (m.MediaStorageBackend IS NULL OR m.MediaStorageBackend=N'LOCAL') AND m.MediaSizeBytes>0
   AND NOT EXISTS(SELECT 1 FROM dbo.TblMessage other WITH(HOLDLOCK) WHERE other.MediaStorageKey=m.MediaStorageKey AND other.MessageID<>m.MessageID)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WITH(HOLDLOCK) WHERE q.StorageKey=m.MediaStorageKey)))
 ORDER BY m.CreatedAtUtc,m.MessageID OPTION(MAXDOP 1);
 INSERT INTO dbo.TblWhatsAppMediaPurge(BusinessID,StorageKey,StorageBackend)
 SELECT @businessId,StorageKey,N'LOCAL' FROM @batch WHERE MediaDue=1;
 DECLARE @queued int=@@ROWCOUNT;
 UPDATE m SET TextContent=CASE WHEN b.TextDue=1 THEN NULL ELSE m.TextContent END,
   TextExpiredAtUtc=CASE WHEN b.TextDue=1 THEN @now ELSE m.TextExpiredAtUtc END,
   MediaExpiredAtUtc=CASE WHEN b.MediaDue=1 THEN @now ELSE m.MediaExpiredAtUtc END,
   MediaStorageKey=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaStorageKey END,
   MediaMimeType=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaMimeType END,
   MediaFileName=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaFileName END,
   MediaSizeBytes=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaSizeBytes END,
   MediaSha256=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaSha256 END,
   MediaStoredAtUtc=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaStoredAtUtc END,
   MediaStorageBackend=CASE WHEN b.MediaDue=1 THEN NULL ELSE m.MediaStorageBackend END
 FROM dbo.TblMessage m JOIN @batch b ON b.MessageID=m.MessageID WHERE m.BusinessID=@businessId;
 SELECT COUNT(CASE WHEN TextDue=1 THEN 1 END) TextExpired,COUNT(CASE WHEN MediaDue=1 THEN 1 END) MediaExpired,@queued Queued FROM @batch;
 `,[{name:"businessId",type:sql.UniqueIdentifier,value:businessId},{name:"version",type:sql.UniqueIdentifier,value:policyVersion}]);
  const row=result.recordset[0];
  if(!row||row.Queued!==row.MediaExpired)throw Error("EXPIRY_REHEARSAL_INCONSISTENT");
  return row;
 });
}
