import { query,sql } from "@/lib/db";
export const RETENTION_PREVIEW_DAYS=[7,30,90,180,365] as const;
export async function getPrivacyInventory(businessId:string,days:number){
 const scope=[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}];
 const [summary,removed]=await Promise.all([
 query<{Messages:number;HiddenMessages:number;OlderMessages:number;OlderMedia:number;HiddenMedia:number}>(
 `SELECT COUNT(1) Messages,
 COALESCE(SUM(CASE WHEN pv.ConversationID IS NULL OR cm.MessageID IS NULL THEN 1 ELSE 0 END),0) HiddenMessages,
 COALESCE(SUM(CASE WHEN m.CreatedAtUtc<DATEADD(day,-@days,SYSUTCDATETIME()) THEN 1 ELSE 0 END),0) OlderMessages,
 COALESCE(SUM(CASE WHEN m.CreatedAtUtc<DATEADD(day,-@days,SYSUTCDATETIME()) AND m.MediaStorageKey IS NOT NULL THEN 1 ELSE 0 END),0) OlderMedia,
 COALESCE(SUM(CASE WHEN (pv.ConversationID IS NULL OR cm.MessageID IS NULL) AND m.MediaStorageKey IS NOT NULL THEN 1 ELSE 0 END),0) HiddenMedia
 FROM dbo.TblMessage m
 JOIN dbo.TblChannelConnection ch ON ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP'
 LEFT JOIN dbo.VwPrivacyCurrentMessage cm ON cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID
 LEFT JOIN dbo.VwPrivacyVisibleConversation pv ON pv.BusinessID=m.BusinessID AND pv.ConversationID=m.ConversationID
 WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL`,[...scope,{name:"days",type:sql.Int,value:days}]),
 query<{PhoneNormalized:string;RemovedAtUtc:Date}>("SELECT PhoneNormalized,RemovedAtUtc FROM dbo.TblWhatsAppRemovedContact WHERE BusinessID=@businessId ORDER BY RemovedAtUtc DESC",scope)
 ]);
 const s=summary.recordset[0];
 return {messages:Number(s?.Messages??0),hiddenMessages:Number(s?.HiddenMessages??0),olderMessages:Number(s?.OlderMessages??0),olderMedia:Number(s?.OlderMedia??0),hiddenMedia:Number(s?.HiddenMedia??0),days,removed:removed.recordset.map(r=>({phone:r.PhoneNormalized,removedAtUtc:r.RemovedAtUtc.toISOString()}))};
}

export type RetentionPlanPreview={
 textDays:number;mediaDays:number;basis:"ORIGINAL_HISTORICAL_TIMESTAMP_OR_STORED";
 totalRows:number;textRows:number;textBytes:number;expiredTextRows:number;expiredTextBytes:number;
 mediaRows:number;declaredMediaBytes:number;expiredMediaRows:number;expiredDeclaredMediaBytes:number;
 mediaUnknownSizeRows:number;expiredMediaUnknownSizeRows:number;historicalFallbackRows:number;
};
type PreviewRow=Omit<RetentionPlanPreview,"textDays"|"mediaDays"|"basis">;
/**
 * Planning only, independent text/media clocks. Count physical retained
 * content (including hidden rows), not visible inbox items. No writes,
 * no content or contact IDs returned. Byte totals are logical payload /
 * declared sizes, not file presence, allocated SQL bytes or deletion savings.
 */
export async function previewIndependentRetention(businessId:string,textDays:number,mediaDays:number):Promise<RetentionPlanPreview>{
 if(!RETENTION_PREVIEW_DAYS.some(n=>n===textDays)||!RETENTION_PREVIEW_DAYS.some(n=>n===mediaDays))throw Error("INVALID_RETENTION_DAYS");
 const result=await query<PreviewRow>(`
 WITH Retained AS (
   SELECT DATALENGTH(m.TextContent) AS TextBytes,
     CASE WHEN m.MediaStorageKey IS NOT NULL THEN 1 ELSE 0 END AS HasMedia,
     CASE WHEN m.MediaStorageKey IS NOT NULL AND m.MediaSizeBytes>=0 THEN CONVERT(bigint,m.MediaSizeBytes) END AS DeclaredMediaBytes,
     CASE WHEN m.IsHistorical=1 AND m.ProviderTimestampUtc IS NOT NULL AND m.ProviderTimestampUtc<=m.CreatedAtUtc
          THEN m.ProviderTimestampUtc ELSE m.CreatedAtUtc END AS AgeAt,
     CASE WHEN m.IsHistorical=1 AND (m.ProviderTimestampUtc IS NULL OR m.ProviderTimestampUtc>m.CreatedAtUtc) THEN 1 ELSE 0 END AS HistoricalFallback
   FROM dbo.TblMessage m
   WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL
     AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch
       WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
 ), Cutoffs AS (
   SELECT DATEADD(day,-@textDays,SYSUTCDATETIME()) AS TextCutoff,
          DATEADD(day,-@mediaDays,SYSUTCDATETIME()) AS MediaCutoff
 )
 SELECT COUNT_BIG(*) AS totalRows,
   COUNT_BIG(CASE WHEN TextBytes>0 THEN 1 END) AS textRows,
   COALESCE(SUM(CONVERT(bigint,TextBytes)),0) AS textBytes,
   COUNT_BIG(CASE WHEN TextBytes>0 AND AgeAt<TextCutoff THEN 1 END) AS expiredTextRows,
   COALESCE(SUM(CASE WHEN AgeAt<TextCutoff THEN CONVERT(bigint,TextBytes) ELSE 0 END),0) AS expiredTextBytes,
   COUNT_BIG(CASE WHEN HasMedia=1 THEN 1 END) AS mediaRows,
   COALESCE(SUM(DeclaredMediaBytes),0) AS declaredMediaBytes,
   COUNT_BIG(CASE WHEN HasMedia=1 AND AgeAt<MediaCutoff THEN 1 END) AS expiredMediaRows,
   COALESCE(SUM(CASE WHEN AgeAt<MediaCutoff THEN DeclaredMediaBytes ELSE 0 END),0) AS expiredDeclaredMediaBytes,
   COUNT_BIG(CASE WHEN HasMedia=1 AND DeclaredMediaBytes IS NULL THEN 1 END) AS mediaUnknownSizeRows,
   COUNT_BIG(CASE WHEN HasMedia=1 AND DeclaredMediaBytes IS NULL AND AgeAt<MediaCutoff THEN 1 END) AS expiredMediaUnknownSizeRows,
   COUNT_BIG(CASE WHEN HistoricalFallback=1 THEN 1 END) AS historicalFallbackRows
 FROM Retained CROSS JOIN Cutoffs`,[
   {name:"businessId",type:sql.UniqueIdentifier,value:businessId},
   {name:"textDays",type:sql.Int,value:textDays},
   {name:"mediaDays",type:sql.Int,value:mediaDays},
 ]);
 const s=result.recordset[0];
 // An aggregate query must return a row even for an empty tenant. Missing
 // or invalid metadata is an error, not a misleading zero.
 function count(key:keyof PreviewRow){
   const v=s?.[key];const n=Number(v);
   if(v==null||!Number.isSafeInteger(n)||n<0)throw Error("RETENTION_PREVIEW_UNAVAILABLE");
   return n;
 }
 return {textDays,mediaDays,basis:"ORIGINAL_HISTORICAL_TIMESTAMP_OR_STORED",
   totalRows:count("totalRows"),textRows:count("textRows"),textBytes:count("textBytes"),
   expiredTextRows:count("expiredTextRows"),expiredTextBytes:count("expiredTextBytes"),
   mediaRows:count("mediaRows"),declaredMediaBytes:count("declaredMediaBytes"),
   expiredMediaRows:count("expiredMediaRows"),expiredDeclaredMediaBytes:count("expiredDeclaredMediaBytes"),
   mediaUnknownSizeRows:count("mediaUnknownSizeRows"),expiredMediaUnknownSizeRows:count("expiredMediaUnknownSizeRows"),
   historicalFallbackRows:count("historicalFallbackRows")};
}
