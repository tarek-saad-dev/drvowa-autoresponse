import { z } from "zod";
import {query,sql,type QueryInput} from "@/lib/db";
import { NotFoundError } from "@/lib/tenancy/errors";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";

export const outboundReceiptSchema=z.object({
 accountKey:z.string().min(1).max(64),
 records:z.array(z.object({
   providerMessageId:z.string().min(1).max(256),
   observedAt:z.string().datetime({offset:true}),
 }).strict()).min(1).max(50),
}).strict();
export type OutboundReceiptBatch=z.infer<typeof outboundReceiptSchema>;

/** Trusted runtime's positive, exact outbound delivery proof only.
 * No text, phone, media, client-supplied tenant, or guessed historical state.
 * Acknowledge only matching current outbound messages; missing rows may arrive
 * later via mirror/canonical ingest. Runtime should retain these for bounded retry.
 */
export async function recordOutboundReceipts(batch:OutboundReceiptBatch,now=Date.now()){
 const channel=await resolveChannelByExternalAccountKey(batch.accountKey);
 if(!channel||channel.runtimeEngine!=="BAILEYS_V7")throw new NotFoundError("Unknown V7 account");
 const byId=new Map<string,string>();
 for(const receipt of batch.records){
  const at=Date.parse(receipt.observedAt);
  if(!Number.isFinite(at)||at>now+60_000||at<now-7*86400_000)continue;
  const previous=byId.get(receipt.providerMessageId);
  if(!previous||Date.parse(previous)>at)byId.set(receipt.providerMessageId,new Date(at).toISOString());
 }
 if(!byId.size)return {acceptedIds:[] as string[]};
 // One bounded parameterized update with exact, binary provider-ID matching.
 // SQL records the first observed proof; duplicates cannot downgrade or clear it.
 const params:QueryInput[]=[{name:"businessId",type:sql.UniqueIdentifier,value:channel.businessId},{name:"channelId",type:sql.UniqueIdentifier,value:channel.channelConnectionId},{name:"accountKey",type:sql.NVarChar(64),value:batch.accountKey}];
 const values=[...byId.entries()].map(([id,at],i)=>{
  params.push({name:"id"+i,type:sql.NVarChar(256),value:id});
  params.push({name:"at"+i,type:sql.DateTime2,value:new Date(at)});
  return "(@id"+i+",@at"+i+")";
 });
 const result=await query<{ProviderMessageID:string}>(`
  UPDATE m SET OutboundDeliveredAtUtc=COALESCE(m.OutboundDeliveredAtUtc,r.ObservedAt)
  OUTPUT INSERTED.ProviderMessageID
  FROM dbo.TblMessage m JOIN (VALUES ${values.join(",")}) r(ProviderMessageID,ObservedAt)
    ON m.ProviderMessageID=r.ProviderMessageID
    AND m.ProviderMessageID COLLATE Latin1_General_100_BIN2=r.ProviderMessageID COLLATE Latin1_General_100_BIN2
    AND DATALENGTH(m.ProviderMessageID)=DATALENGTH(r.ProviderMessageID)
  WHERE m.BusinessID=@businessId AND m.ChannelConnectionID=@channelId
    AND m.Direction=N'OUTBOUND' AND m.IsHistorical=0 AND m.PrivacyPurgedAtUtc IS NULL
    AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID
      AND ch.ExternalAccountKey=@accountKey
      AND ch.ExternalAccountKey COLLATE Latin1_General_100_BIN2=@accountKey COLLATE Latin1_General_100_BIN2
      AND DATALENGTH(ch.ExternalAccountKey)=DATALENGTH(@accountKey)
      AND ch.RuntimeEngine=N'BAILEYS_V7' AND ch.Channel=N'WHATSAPP' AND ch.Provider=N'BAILEYS')
    AND EXISTS(SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
    AND EXISTS(SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=m.BusinessID AND pv.ConversationID=m.ConversationID)`,params);
 return {acceptedIds:result.recordset.map(row=>row.ProviderMessageID).filter(id=>byId.has(id))};
}
