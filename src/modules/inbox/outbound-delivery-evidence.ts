import {getChannelConnection} from "@/modules/channels/repository";
import {getAccountDeliveryEvidence,type OutboundDeliveryEvidence} from "@/modules/channels/runtime-client";
import type {Message} from "@/types/domain";

/** Read only: exact IDs from already privacy-scoped thread; no client supplied provider IDs. */
export async function attachRecentOutboundEvidence(businessId:string,messages:Message[]):Promise<Array<Message & {deliveryEvidence?:OutboundDeliveryEvidence}>> {
 const cutoff=Date.now()-30*60_000;
 const recent=messages.filter(m=>m.businessId===businessId&&m.direction==="OUTBOUND"&&m.deliveryEvidence!=="DELIVERED"&&!m.isHistorical&&m.createdAtUtc.getTime()>=cutoff&&m.providerMessageId).slice(-50);
 if(!recent.length)return messages;
 const channelId=recent[0].channelConnectionId;
 if(recent.some(m=>m.channelConnectionId!==channelId))return messages;
 try {
  const channel=await getChannelConnection({businessId,channelConnectionId:channelId});
  if(!channel?.externalAccountKey||channel.runtimeEngine!=="BAILEYS_V7")return messages;
  const evidence=await getAccountDeliveryEvidence(channel.externalAccountKey,recent.map(m=>m.providerMessageId));
  return messages.map(m=>m.businessId===businessId&&m.direction==="OUTBOUND"&&!m.isHistorical&&m.deliveryEvidence!=="DELIVERED"&&m.channelConnectionId===channelId&&evidence.has(m.providerMessageId)?{...m,deliveryEvidence:evidence.get(m.providerMessageId)}:m);
 } catch {return messages;}
}
