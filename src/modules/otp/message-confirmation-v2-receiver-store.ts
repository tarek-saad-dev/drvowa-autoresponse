import {query,sql} from "@/lib/db";
import {getChannelConnection} from "@/modules/channels/repository";
import type {Integration} from "@/types/domain";
import type {ConfirmationChannel} from "./message-confirmation-policy";
import {verifyCanonicalReceiverMapping,type CanonicalReceiverEvidence} from "./message-confirmation-v2-receiver";
import {isMessageConfirmationV2Available} from "./message-confirmation-v2-admission";
import {OtpApiError} from "./service";

type MappingRow={
 MappingID:string;TenantID:string;BusinessID:string;IntegrationID:string;ChannelID:string;AccountKey:string;
 DestinationPhone:string;ObservedSelfJid:string;EvidenceDigest:string;VerifierKeyID:string;Signature:string;
 ObservedAtUtc:Date;ExpiresAtUtc:Date;Status:"ACTIVE"|"REVOKED";
};
export type VerifiedMappingBinding={
 mappingId:string;observedSelfJid:string;evidenceDigest:string;verifierKeyId:string;signature:string;
 observedAtUtc:Date;expiresAtUtc:Date;
};
const fields=`m.MappingID,m.TenantID,m.BusinessID,m.IntegrationID,m.ChannelID,m.AccountKey,m.DestinationPhone,
 m.ObservedSelfJid,m.EvidenceDigest,m.VerifierKeyID,m.Signature,m.ObservedAtUtc,m.ExpiresAtUtc,m.Status`;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const uuidParam=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const unready=()=>new OtpApiError("MESSAGE_CONFIRMATION_UNAVAILABLE",503,"Message confirmation is unavailable");
function assertAvailable(){
 if(!isMessageConfirmationV2Available())throw unready();
}
function lowerId(value:string):string {
 if(typeof value!=="string"||!UUID.test(value))throw unready();
 return value.toLowerCase();
}
function trustedKey(){
 // A pinned independent public verifier key, never a key supplied by the
 // mapping row or caller. Absence is unavailable. No phone/env inference.
 const keyId=process.env.CUT_CLUB_V2_RECEIVER_VERIFIER_KEY_ID?.trim();
 const publicKeyPem=process.env.CUT_CLUB_V2_RECEIVER_VERIFIER_PUBLIC_KEY_PEM?.trim();
 if(!keyId||!publicKeyPem)throw unready();
 return {keyId,publicKeyPem};
}
async function resolveOne(row:MappingRow|undefined,expectedBusiness:string,expectedIntegration:string,expectedTenant?:string){
 if(!row)throw unready();
 const tenantId=lowerId(row.TenantID),businessId=lowerId(row.BusinessID),integrationId=lowerId(row.IntegrationID),channelId=lowerId(row.ChannelID);
 if(businessId!==expectedBusiness||integrationId!==expectedIntegration||(expectedTenant!==undefined&&tenantId!==expectedTenant))throw unready();
 // Live server lookup supplies account identity. The signed row alone cannot
 // enroll another channel, account or destination.
 const channel=await getChannelConnection({businessId,channelConnectionId:channelId});
 if(!channel||!channel.isActive||channel.status!=="ACTIVE"||channel.channel!=="WHATSAPP"||channel.provider!=="BAILEYS"||
  lowerId(channel.businessId)!==businessId||lowerId(channel.channelConnectionId)!==channelId||!channel.externalAccountKey)throw unready();
 const evidence:CanonicalReceiverEvidence={mappingId:lowerId(row.MappingID),tenantId,businessId,integrationId,channelId,
  accountKey:row.AccountKey,destinationPhone:row.DestinationPhone,observedSelfJid:row.ObservedSelfJid,evidenceDigest:row.EvidenceDigest,
  verifierKeyId:row.VerifierKeyID,signature:row.Signature,observedAtMs:row.ObservedAtUtc.getTime(),expiresAtMs:row.ExpiresAtUtc.getTime(),status:row.Status};
 const expected={tenantId,businessId,integrationId,channelId,accountKey:channel.externalAccountKey};
 const verified=verifyCanonicalReceiverMapping(evidence,expected,trustedKey(),Date.now());
 if(!verified)throw unready();
 const binding:VerifiedMappingBinding={mappingId:evidence.mappingId,observedSelfJid:evidence.observedSelfJid,evidenceDigest:evidence.evidenceDigest,
  verifierKeyId:evidence.verifierKeyId,signature:evidence.signature,observedAtUtc:row.ObservedAtUtc,expiresAtUtc:row.ExpiresAtUtc};
 return {pair:verified,binding};
}
/** Trusted integration is obtained only by the OTP-scoped bearer lookup in
 * the canonical HTTP assembler. Query enrolled mapping by integration, never
 * request-supplied channel or destination. The external tenant must match
 * the separately signed enrollment. */
export async function resolveProductionReceiverForIntegration(integration:Integration,requestedTenant:string){
 assertAvailable();
 if(integration.type!=="DRVO_ERP"||integration.status!=="ACTIVE")throw unready();
 const business=lowerId(integration.businessId),id=lowerId(integration.integrationId),tenant=lowerId(requestedTenant);
 const rows=await query<MappingRow>(`SELECT TOP(2) ${fields}
 FROM dbo.TblCutClubVerifiedReceiverV2 m JOIN dbo.TblIntegration i ON i.IntegrationID=m.IntegrationID AND i.BusinessID=m.BusinessID
 WHERE m.BusinessID=@business AND m.IntegrationID=@integration AND m.Status='ACTIVE'
 AND m.ExpiresAtUtc>SYSUTCDATETIME() AND i.Type=N'DRVO_ERP' AND i.Status=N'ACTIVE'`,
 [uuidParam("business",business),uuidParam("integration",id)]);
 if(rows.recordset.length!==1)throw unready();
 return resolveOne(rows.recordset[0],business,id,tenant);
}
/** Inbound path uses existing authenticated live runtime account identity;
 * no public endpoint accepts inbound login evidence. */
export async function resolveProductionReceiverForInbound(channel:ConfirmationChannel){
 assertAvailable();
 const business=lowerId(channel.businessId),channelId=lowerId(channel.channelConnectionId);
 const rows=await query<MappingRow>(`SELECT TOP(2) ${fields}
 FROM dbo.TblCutClubVerifiedReceiverV2 m JOIN dbo.TblIntegration i ON i.IntegrationID=m.IntegrationID AND i.BusinessID=m.BusinessID
 WHERE m.BusinessID=@business AND m.ChannelID=@channel AND m.Status='ACTIVE'
 AND m.AccountKey=@account COLLATE Latin1_General_100_BIN2 AND m.ExpiresAtUtc>SYSUTCDATETIME()
 AND i.Type=N'DRVO_ERP' AND i.Status=N'ACTIVE'`,
 [uuidParam("business",business),uuidParam("channel",channelId),{name:"account",type:sql.NVarChar(256),value:channel.accountKey}]);
 if(rows.recordset.length!==1)throw unready();
 const checked=await resolveOne(rows.recordset[0],business,lowerId(rows.recordset[0].IntegrationID));
 if(checked.pair.channelId!==channelId||checked.pair.accountKey!==channel.accountKey)throw unready();
 return checked;
}
