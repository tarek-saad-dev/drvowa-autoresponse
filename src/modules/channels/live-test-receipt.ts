import {query,sql} from "@/lib/db";

/** Called only after an exact claimed diagnostic message is recognized by trusted inbound.
 * Preserve receipt data and never downgrade a delivered receipt. A later runtime receipt
 * merge does not clear the synthetic flag. No normal message/conversation is created.
 */
export async function markLiveTestInboundReceipt(input:{businessId:string;channelConnectionId:string;providerMessageId:string;capturedAt:Date}):Promise<void>{
 await query(`
  MERGE dbo.TblRuntimeInboundReceipt WITH (HOLDLOCK) AS target
  USING (SELECT @channelId AS ChannelConnectionID,@pmid AS ProviderMessageID) source
  ON target.ChannelConnectionID=source.ChannelConnectionID AND target.ProviderMessageID=source.ProviderMessageID
  WHEN MATCHED AND target.BusinessID=@businessId THEN UPDATE SET IsLiveTest=1
  WHEN NOT MATCHED THEN INSERT(BusinessID,ChannelConnectionID,ProviderMessageID,CapturedAtUtc,DeliveryStatus,IsLiveTest)
   VALUES(@businessId,@channelId,@pmid,@captured,N'PENDING',1);`,
  [{name:"businessId",type:sql.UniqueIdentifier,value:input.businessId},
   {name:"channelId",type:sql.UniqueIdentifier,value:input.channelConnectionId},
   {name:"pmid",type:sql.NVarChar(256),value:input.providerMessageId},
   {name:"captured",type:sql.DateTime2,value:input.capturedAt}]);
}

/** Durable receipt identity survives expiration of the detailed test evidence.
 * A matching provider ID must already have been classified by trusted ingest.
 */
export async function isKnownLiveTestInboundReceipt(input:{businessId:string;channelConnectionId:string;providerMessageId:string}):Promise<boolean>{
 const r=await query<{Found:number}>(`
 SELECT TOP (1) 1 AS Found FROM dbo.TblRuntimeInboundReceipt
 WHERE BusinessID=@businessId AND ChannelConnectionID=@channelId AND ProviderMessageID=@pmid AND IsLiveTest=1`,
 [{name:"businessId",type:sql.UniqueIdentifier,value:input.businessId},
 {name:"channelId",type:sql.UniqueIdentifier,value:input.channelConnectionId},
 {name:"pmid",type:sql.NVarChar(256),value:input.providerMessageId}]);
 return r.recordset.length>0;
}
