import {query,sql} from "@/lib/db";

// Advisory only. TOP limits rows checked, not total database scan cost.
export const EXPIRY_BATCH_SIZE=100;
const gates=["RECOVERY_VERIFIED","OWNER_DELETION_CONSENT","DURABLE_DELIVERY_EVIDENCE","RUNTIME_PENDING_STATE","DERIVED_DATA_AND_WRITER_FENCES","PHYSICAL_PURGE_VERIFIED"] as const;
type BatchRow={sampledRows:number;moreCandidates:number;textCandidates:number;mediaCandidates:number;activeAiRows:number;activeEscalationRows:number;unresolvedOutboundRows:number;sharedMediaRows:number;invalidMediaRows:number;derivedRows:number;queuedMediaRows:number;historicalFallbackRows:number;blockedRows:number;legacyAutomaticConfigured:number};
const fields=["sampledRows","moreCandidates","textCandidates","mediaCandidates","activeAiRows","activeEscalationRows","unresolvedOutboundRows","sharedMediaRows","invalidMediaRows","derivedRows","queuedMediaRows","historicalFallbackRows","blockedRows","legacyAutomaticConfigured"] as const;
export async function previewExpirationBatch(businessId:string){
 const r=await query<BatchRow>(`
 WITH Policy AS (
   SELECT PlannedTextDays,PlannedMediaDays,RetentionDays,AutomaticEnabledAtUtc,
          SYSUTCDATETIME() AS AsOfUtc
   FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@businessId
 ), Candidate AS (
   SELECT TOP (101) m.MessageID,m.CreatedAtUtc,m.ConversationID,m.Direction,m.MediaStorageKey,
     m.MediaStorageBackend,m.MediaSizeBytes,
     CASE WHEN p.PlannedTextDays IS NOT NULL AND m.TextExpiredAtUtc IS NULL AND DATALENGTH(m.TextContent)>0
       AND age.AgeAt<DATEADD(day,-p.PlannedTextDays,p.AsOfUtc) THEN 1 ELSE 0 END AS TextDue,
     CASE WHEN p.PlannedMediaDays IS NOT NULL AND m.MediaExpiredAtUtc IS NULL AND m.MediaStorageKey IS NOT NULL
       AND age.AgeAt<DATEADD(day,-p.PlannedMediaDays,p.AsOfUtc) THEN 1 ELSE 0 END AS MediaDue,
     CASE WHEN m.IsHistorical=1 AND (m.ProviderTimestampUtc IS NULL OR m.ProviderTimestampUtc>m.CreatedAtUtc) THEN 1 ELSE 0 END AS FallbackAge
   FROM dbo.TblMessage m CROSS JOIN Policy p
   CROSS APPLY (SELECT CASE WHEN m.IsHistorical=1 AND m.ProviderTimestampUtc IS NOT NULL AND m.ProviderTimestampUtc<=m.CreatedAtUtc
      THEN m.ProviderTimestampUtc ELSE m.CreatedAtUtc END AS AgeAt) age
   WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL
     AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
     AND ((p.PlannedTextDays IS NOT NULL AND m.TextExpiredAtUtc IS NULL AND DATALENGTH(m.TextContent)>0 AND age.AgeAt<DATEADD(day,-p.PlannedTextDays,p.AsOfUtc))
       OR (p.PlannedMediaDays IS NOT NULL AND m.MediaExpiredAtUtc IS NULL AND m.MediaStorageKey IS NOT NULL AND age.AgeAt<DATEADD(day,-p.PlannedMediaDays,p.AsOfUtc)))
   ORDER BY m.CreatedAtUtc,m.MessageID
 ), Batch AS (
   SELECT TOP (100) * FROM Candidate ORDER BY CreatedAtUtc,MessageID
 ), Checks AS (
   SELECT b.*,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblAiReplyJob j WHERE j.BusinessID=@businessId AND j.ConversationID=b.ConversationID
       AND j.Status NOT IN(N'SENT',N'SKIPPED',N'FAILED',N'COALESCED')) THEN 1 ELSE 0 END ActiveAi,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblHumanEscalation e WHERE e.BusinessID=@businessId AND e.ConversationID=b.ConversationID
       AND (e.ResolvedAtUtc IS NULL OR e.NotificationStatus IN(N'PENDING',N'SENDING',N'UNKNOWN'))) THEN 1 ELSE 0 END ActiveEscalation,
     -- Until durable delivery evidence lands, protect outbound rows and
     -- conservatively protect tenants with unresolved outbound reservations.
     CASE WHEN b.Direction=N'OUTBOUND' OR EXISTS(SELECT 1 FROM dbo.TblUsageReservation u WHERE u.BusinessID=@businessId
       AND u.EventType=N'WHATSAPP_OUTBOUND_MESSAGE' AND u.State IN(N'RESERVED',N'UNCERTAIN')) THEN 1 ELSE 0 END UnresolvedOutbound,
     CASE WHEN b.MediaStorageKey IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.TblMessage other WHERE other.MediaStorageKey=b.MediaStorageKey
       AND other.MessageID<>b.MessageID) THEN 1 ELSE 0 END SharedMedia,
     CASE WHEN b.MediaStorageKey IS NOT NULL AND (LEN(b.MediaStorageKey+N'#')<>65 OR b.MediaStorageKey COLLATE Latin1_General_100_BIN2 LIKE '%[^0-9a-f]%'
       OR (b.MediaStorageBackend IS NOT NULL AND (b.MediaStorageBackend COLLATE Latin1_General_100_BIN2<>N'LOCAL' OR LEN(b.MediaStorageBackend+N'#')<>6)) OR b.MediaSizeBytes IS NULL OR b.MediaSizeBytes<=0) THEN 1 ELSE 0 END InvalidMedia,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblAiReplyJob j WHERE j.BusinessID=@businessId AND j.TriggerMessageID=b.MessageID)
       OR EXISTS(SELECT 1 FROM dbo.TblPulseMessageScan s WHERE s.BusinessID=@businessId AND s.MessageID=b.MessageID)
       OR EXISTS(SELECT 1 FROM dbo.TblPulseSignal s WHERE s.BusinessID=@businessId AND s.MessageID=b.MessageID)
       OR EXISTS(SELECT 1 FROM dbo.TblPulseAiAssessment s WHERE s.BusinessID=@businessId AND s.MessageID=b.MessageID) THEN 1 ELSE 0 END DerivedData,
     CASE WHEN b.MediaStorageKey IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WHERE q.StorageKey=b.MediaStorageKey) THEN 1 ELSE 0 END QueuedMedia
   FROM Batch b
 )
 SELECT COUNT_BIG(*) sampledRows,
   CASE WHEN (SELECT COUNT_BIG(*) FROM Candidate)>100 THEN 1 ELSE 0 END moreCandidates,
   COUNT_BIG(CASE WHEN TextDue=1 THEN 1 END) textCandidates,
   COUNT_BIG(CASE WHEN MediaDue=1 THEN 1 END) mediaCandidates,
   COUNT_BIG(CASE WHEN ActiveAi=1 THEN 1 END) activeAiRows,
   COUNT_BIG(CASE WHEN ActiveEscalation=1 THEN 1 END) activeEscalationRows,
   COUNT_BIG(CASE WHEN UnresolvedOutbound=1 THEN 1 END) unresolvedOutboundRows,
   COUNT_BIG(CASE WHEN SharedMedia=1 THEN 1 END) sharedMediaRows,
   COUNT_BIG(CASE WHEN InvalidMedia=1 THEN 1 END) invalidMediaRows,
   COUNT_BIG(CASE WHEN DerivedData=1 THEN 1 END) derivedRows,
   COUNT_BIG(CASE WHEN QueuedMedia=1 THEN 1 END) queuedMediaRows,
   COUNT_BIG(CASE WHEN FallbackAge=1 THEN 1 END) historicalFallbackRows,
   COUNT_BIG(CASE WHEN ActiveAi=1 OR ActiveEscalation=1 OR UnresolvedOutbound=1 OR SharedMedia=1 OR InvalidMedia=1 OR DerivedData=1 OR QueuedMedia=1 THEN 1 END) blockedRows,
   CASE WHEN EXISTS(SELECT 1 FROM Policy WHERE RetentionDays IS NOT NULL AND AutomaticEnabledAtUtc IS NOT NULL) THEN 1 ELSE 0 END legacyAutomaticConfigured
 FROM Checks OPTION(MAXDOP 1)`,[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}]);
 const row=r.recordset[0],counts={} as BatchRow;
 for(const key of fields){const raw=row?.[key],n=Number(raw);if(raw==null||!Number.isSafeInteger(n)||n<0)throw Error("EXPIRY_BATCH_UNAVAILABLE");counts[key]=n;}
 if(counts.sampledRows>EXPIRY_BATCH_SIZE||counts.moreCandidates>1||counts.legacyAutomaticConfigured>1||
   fields.filter(k=>k!=="moreCandidates"&&k!=="legacyAutomaticConfigured").some(k=>counts[k]>counts.sampledRows)||
   counts.blockedRows<Math.max(counts.activeAiRows,counts.activeEscalationRows,counts.unresolvedOutboundRows,counts.sharedMediaRows,counts.invalidMediaRows,counts.derivedRows,counts.queuedMediaRows))throw Error("EXPIRY_BATCH_INVALID");
 return {...counts,mode:"BATCH_PREVIEW_ONLY" as const,limit:EXPIRY_BATCH_SIZE,moreCandidates:Boolean(counts.moreCandidates),
   legacyAutomaticConfigured:Boolean(counts.legacyAutomaticConfigured),activationAllowed:false as const,authorizedRows:0 as const,unresolvedGates:gates};
}
