import { createHash, randomUUID } from "node:crypto";
import { sql, withTransaction } from "@/lib/db";
import { RateLimitError } from "@/lib/security/rate-limit";
import { getChannelConnection } from "@/modules/channels/repository";
import type { Integration } from "@/types/domain";
import { normalizeOtpPhone } from "./crypto";
import { OtpApiError } from "./service";
import { collectLiveConfirmationEvidence, confirmationMessage, confirmationReferenceDigest,
  createConfirmationReference, type ConfirmationChannel, type ConfirmationInbound } from "./message-confirmation-policy";

type Purpose="LOGIN"|"CUT_CLUB_SIGNUP";
export type V2Scope={businessId:string;integrationId:string;channelId:string;accountKey:string;destinationPhone:string};
export type V2Pair=V2Scope&{tenantId:string};
type V2StartInput={integration:Integration;tenantId:string;requestId:string;phone:string;purpose:Purpose};
type V2ConsumeInput=V2StartInput&{challengeId:string};
type V2Row={
  TenantID:string;RequestID:string;ChallengeID:string;BusinessID:string;IntegrationID:string;ChannelID:string;
  AccountKey:string;DestinationPhone:string;PhoneNormalized:string;Purpose:Purpose;
  CreatedAtUtc:Date;ExpiresAtUtc:Date;InboundAtUtc:Date|null;ConsumedAtUtc:Date|null;
};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PHONE=/^[1-9][0-9]{7,14}$/;
const equalId=(a:string,b:string)=>UUID.test(a)&&UUID.test(b)&&a.toLowerCase()===b.toLowerCase();
const unready=()=>new OtpApiError("MESSAGE_CONFIRMATION_UNAVAILABLE",503,"Message confirmation is unavailable");
const invalid=()=>new OtpApiError("MESSAGE_CONFIRMATION_EXPIRED_OR_USED",410,"Message confirmation expired or already used");
const bad=()=>new OtpApiError("INVALID_REQUEST",400,"Invalid login request");

import {isMessageConfirmationV2Available} from "./message-confirmation-v2-admission";
export {isMessageConfirmationV2Available};
import {resolveProductionReceiverForIntegration,resolveProductionReceiverForInbound,type VerifiedMappingBinding} from "./message-confirmation-v2-receiver-store";
const uuidParam=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const textParam=(name:string,value:string,length:number)=>({name,type:sql.NVarChar(length),value});
const scopeSql="TenantID=@tenantId AND BusinessID=@businessId AND IntegrationID=@integrationId AND ChannelID=@channelId AND AccountKey=@accountKey AND DestinationPhone=@destinationPhone";
const liveScopeSql=`EXISTS(SELECT 1 FROM dbo.TblIntegration i WITH (UPDLOCK,HOLDLOCK)
  WHERE i.IntegrationID=@integrationId AND i.BusinessID=@businessId AND i.Type=N'DRVO_ERP' AND i.Status=N'ACTIVE')
  AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection c WITH (UPDLOCK,HOLDLOCK)
  WHERE c.ChannelConnectionID=@channelId AND c.BusinessID=@businessId AND c.Channel=N'WHATSAPP' AND c.Provider=N'BAILEYS'
    AND c.Status=N'ACTIVE' AND c.IsActive=1 AND c.ExternalAccountKey COLLATE Latin1_General_100_BIN2=@accountKey)`;
const output=`INSERTED.TenantID,INSERTED.RequestID,INSERTED.ChallengeID,INSERTED.BusinessID,INSERTED.IntegrationID,
  INSERTED.ChannelID,INSERTED.AccountKey,INSERTED.DestinationPhone,INSERTED.PhoneNormalized,INSERTED.Purpose,
  INSERTED.CreatedAtUtc,INSERTED.ExpiresAtUtc,INSERTED.InboundAtUtc,INSERTED.ConsumedAtUtc`;
function storedScope(row:V2Row):V2Scope {
  return {businessId:row.BusinessID.toLowerCase(),integrationId:row.IntegrationID.toLowerCase(),
    channelId:row.ChannelID.toLowerCase(),accountKey:row.AccountKey,destinationPhone:row.DestinationPhone};
}
function storedIdentity(row:V2Row) {
  return {tenantId:row.TenantID.toLowerCase(),requestId:row.RequestID.toLowerCase(),
    challengeId:row.ChallengeID.toLowerCase(),phone:row.PhoneNormalized,purpose:row.Purpose,scope:storedScope(row)};
}
function v2Digest(pair:V2Pair,v1ProofDigest:string):string {
  // The inner digest is the existing secret-keyed, exact sender/channel proof.
  // A distinct version/tenant domain prevents consumption of legacy v1 receipts.
  return createHash("sha256").update(JSON.stringify(["cut-club-confirmation-proof-v2",pair.tenantId,pair.destinationPhone,v1ProofDigest])).digest("hex");
}
function pairedConfig(raw:V2Pair):V2Pair {
  if(![raw.tenantId,raw.businessId,raw.integrationId,raw.channelId].every(v=>UUID.test(v))||
    !PHONE.test(raw.destinationPhone)||!raw.accountKey||raw.accountKey.length>256)throw unready();
  return {...raw,tenantId:raw.tenantId.toLowerCase(),businessId:raw.businessId.toLowerCase(),
    integrationId:raw.integrationId.toLowerCase(),channelId:raw.channelId.toLowerCase()};
}
function scopedParams(s:V2Pair) {
  return [uuidParam("tenantId",s.tenantId),uuidParam("businessId",s.businessId),uuidParam("integrationId",s.integrationId),
    uuidParam("channelId",s.channelId),textParam("accountKey",s.accountKey,256),textParam("destinationPhone",s.destinationPhone,20)];
}
const inputIdentity=(input:V2StartInput,scope:V2Pair)=>{
  // Tenant binding originates in separately pinned integration configuration.
  // A requested tenant is accepted only if it equals that authenticated pair.
  if(input.integration.type!=="DRVO_ERP"||input.integration.status!=="ACTIVE"||
    !equalId(input.integration.businessId,scope.businessId)||!equalId(input.integration.integrationId,scope.integrationId)||
    !equalId(input.tenantId,scope.tenantId))throw unready();
  const phone=normalizeOtpPhone(input.phone);
  if(!phone||!UUID.test(input.requestId)||(input.purpose!=="LOGIN"&&input.purpose!=="CUT_CLUB_SIGNUP"))throw bad();
  return {phone,purpose:input.purpose,requestId:input.requestId.toLowerCase()};
};
async function isActiveChannel(scope:V2Pair):Promise<boolean>{
  const channel=await getChannelConnection({businessId:scope.businessId,channelConnectionId:scope.channelId});
  return !!channel&&channel.isActive&&channel.status==="ACTIVE"&&channel.channel==="WHATSAPP"&&channel.provider==="BAILEYS"&&
    equalId(channel.businessId,scope.businessId)&&equalId(channel.channelConnectionId,scope.channelId)&&channel.externalAccountKey===scope.accountKey;
}
function createDraft(raw:V2Pair,mapping?:VerifiedMappingBinding) {
  const pair=pairedConfig(raw);
  // A production operation re-checks the exact signed receiver mapping under
  // the same transaction locks as its mutation. Revocation, expiry, changed
  // account/owner evidence or a different signature fail closed.
  const writeScopeSql=mapping?`${liveScopeSql}
    AND EXISTS(SELECT 1 FROM dbo.TblCutClubVerifiedReceiverV2 m WITH (UPDLOCK,HOLDLOCK)
    WHERE m.MappingID=@mappingId AND m.TenantID=@tenantId AND m.BusinessID=@businessId
      AND m.IntegrationID=@integrationId AND m.ChannelID=@channelId AND m.AccountKey=@accountKey
      AND m.DestinationPhone=@destinationPhone AND m.Status='ACTIVE' AND m.ObservedSelfJid=@selfJid
      AND m.EvidenceDigest=@evidenceDigest AND m.VerifierKeyID=@verifierKeyId AND m.Signature=@signature
      AND m.ObservedAtUtc=@mappingObserved AND m.ExpiresAtUtc=@mappingExpires AND m.ExpiresAtUtc>SYSUTCDATETIME())`:liveScopeSql;
  const writerScopeParams=()=>[...scopedParams(pair),...(mapping?[
    uuidParam("mappingId",mapping.mappingId),textParam("selfJid",mapping.observedSelfJid,64),
    textParam("evidenceDigest",mapping.evidenceDigest,64),textParam("verifierKeyId",mapping.verifierKeyId,64),
    textParam("signature",mapping.signature,86),{name:"mappingObserved",type:sql.DateTime2,value:mapping.observedAtUtc},
    {name:"mappingExpires",type:sql.DateTime2,value:mapping.expiresAtUtc}
  ]:[])];
  const confirmationChannel:ConfirmationChannel={businessId:pair.businessId,channelConnectionId:pair.channelId,accountKey:pair.accountKey};
  async function start(input:V2StartInput) {
    const {phone,purpose,requestId}=inputIdentity(input,pair);
    if(!await isActiveChannel(pair))throw unready();
    const challengeId=randomUUID(),reference=createConfirmationReference(),
      digest=v2Digest(pair,confirmationReferenceDigest(confirmationChannel,phone,reference));
    return withTransaction(async trx=>{
      const locked=await trx.query<{lockStatus:number}>(`DECLARE @lockStatus INT; EXEC @lockStatus=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',
        @LockOwner='Transaction',@LockTimeout=10000; SELECT @lockStatus AS lockStatus;`,
        [textParam("resource","drvo:message-confirm:"+pair.businessId,128)]);
      if((locked.recordset[0]?.lockStatus??-1)<0)throw unready();
      const params=[...writerScopeParams(),textParam("phone",phone,20),textParam("purpose",purpose,24),uuidParam("requestId",requestId)];
      const counts=await trx.query<{RequestCount:number;HourCount:number;TooRecent:number;BusinessHour:number;Duplicate:number}>(`
        WITH requests AS (
          SELECT IntegrationID,RequestID,PhoneNormalized,CreatedAtUtc FROM dbo.TblCutClubMessageConfirmation WHERE BusinessID=@businessId
          UNION ALL
          SELECT IntegrationID,RequestID,PhoneNormalized,CreatedAtUtc FROM dbo.TblCutClubMessageConfirmationV2 WHERE BusinessID=@businessId
        )
        SELECT COUNT(CASE WHEN PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(HOUR,-24,SYSUTCDATETIME()) THEN 1 END) AS RequestCount,
          COUNT(CASE WHEN PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(HOUR,-1,SYSUTCDATETIME()) THEN 1 END) AS HourCount,
          COUNT(CASE WHEN PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(SECOND,-15,SYSUTCDATETIME()) THEN 1 END) AS TooRecent,
          COUNT(CASE WHEN CreatedAtUtc>DATEADD(HOUR,-1,SYSUTCDATETIME()) THEN 1 END) AS BusinessHour,
          COUNT(CASE WHEN IntegrationID=@integrationId AND RequestID=@requestId THEN 1 END) AS Duplicate FROM requests;`,params);
      const c=counts.recordset[0];
      if(!c)throw unready();
      if(c.Duplicate)throw new OtpApiError("REQUEST_ID_CONFLICT",409,"Request already started");
      if(c.TooRecent||c.HourCount>=3||c.RequestCount>=10||c.BusinessHour>=100)throw new RateLimitError(c.TooRecent?15:3600);
      const inserted=await trx.query<V2Row>(`
        DECLARE @now DATETIME2(3)=SYSUTCDATETIME();
        INSERT dbo.TblCutClubMessageConfirmationV2(ChallengeID,TenantID,BusinessID,IntegrationID,ChannelID,AccountKey,
          DestinationPhone,RequestID,PhoneNormalized,Purpose,ReferenceDigest,Status,CreatedAtUtc,ExpiresAtUtc)
        OUTPUT ${output}
        SELECT @challengeId,@tenantId,@businessId,@integrationId,@channelId,@accountKey,@destinationPhone,@requestId,
          @phone,@purpose,@digest,'PENDING',@now,DATEADD(SECOND,120,@now) WHERE ${writeScopeSql};`,
        [...params,uuidParam("challengeId",challengeId),textParam("digest",digest,64)]);
      if(inserted.recordset.length!==1)throw unready();
      const row=inserted.recordset[0];
      return {...storedIdentity(row),createdAtMs:row.CreatedAtUtc.getTime(),expiresAtMs:row.ExpiresAtUtc.getTime(),message:confirmationMessage(reference)};
    });
  }
  /** This is reached only by a future trusted runtime inbound dispatcher, never an HTTP proof endpoint. */
  async function accept(channel:ConfirmationChannel,event:ConfirmationInbound):Promise<boolean>{
    if(!equalId(channel.businessId,pair.businessId)||!equalId(channel.channelConnectionId,pair.channelId)||
      channel.accountKey!==pair.accountKey||!await isActiveChannel(pair))return false;
    const evidence=collectLiveConfirmationEvidence(confirmationChannel,event,new Date());
    if(!evidence)return false;
    return withTransaction(async trx=>{
      const accepted=await trx.query<{ChallengeID:string}>(`
        DECLARE @now DATETIME2(3)=SYSUTCDATETIME();
        UPDATE c WITH (UPDLOCK,HOLDLOCK)
        SET Status='CONFIRMED',InboundAtUtc=@occurredAt,ConfirmedAtUtc=@now,InboundProviderMessageID=@messageId
        OUTPUT INSERTED.ChallengeID
        FROM dbo.TblCutClubMessageConfirmationV2 c
        WHERE ${scopeSql} AND PhoneNormalized=@phone AND ReferenceDigest=@digest AND Status='PENDING'
          AND ExpiresAtUtc>@now AND @occurredAt>=CreatedAtUtc AND @occurredAt<=@now AND @occurredAt<ExpiresAtUtc
          AND ${writeScopeSql}
          AND NOT EXISTS(SELECT 1 FROM dbo.TblCutClubMessageConfirmationV2 prior WITH (UPDLOCK,HOLDLOCK)
            WHERE prior.ChannelID=@channelId AND prior.InboundProviderMessageID=@messageId)
          AND NOT EXISTS(SELECT 1 FROM dbo.TblCutClubMessageConfirmation prior WITH (UPDLOCK,HOLDLOCK)
            WHERE prior.ChannelConnectionID=@channelId AND prior.InboundProviderMessageID=@messageId);`,
        [...writerScopeParams(),textParam("phone",evidence.phoneNormalized,20),
          textParam("digest",v2Digest(pair,evidence.referenceDigest),64),textParam("messageId",evidence.providerMessageId,256),
          {name:"occurredAt",type:sql.DateTime2,value:evidence.occurredAtUtc}]);
      return accepted.recordset.length===1;
    });
  }
  async function consume(input:V2ConsumeInput) {
    const {phone,purpose,requestId}=inputIdentity(input,pair);
    if(!UUID.test(input.challengeId))throw invalid();
    if(!await isActiveChannel(pair))throw unready();
    return withTransaction(async trx=>{
      const params=[...writerScopeParams(),uuidParam("requestId",requestId),uuidParam("challengeId",input.challengeId),
        textParam("phone",phone,20),textParam("purpose",purpose,24)];
      const match=`${scopeSql} AND RequestID=@requestId AND ChallengeID=@challengeId AND PhoneNormalized=@phone AND Purpose=@purpose AND ${writeScopeSql}`;
      const consumed=await trx.query<V2Row>(`
        DECLARE @now DATETIME2(3)=SYSUTCDATETIME();
        UPDATE dbo.TblCutClubMessageConfirmationV2 WITH (UPDLOCK,HOLDLOCK)
        SET Status='CONSUMED',ConsumedAtUtc=@now
        OUTPUT ${output}
        WHERE ${match} AND Status='CONFIRMED' AND ConfirmedAtUtc IS NOT NULL AND InboundAtUtc IS NOT NULL
          AND InboundProviderMessageID IS NOT NULL AND ExpiresAtUtc>@now AND ConsumedAtUtc IS NULL;`,params);
      if(consumed.recordset.length===1){
        const row=consumed.recordset[0];
        if(!row.InboundAtUtc||!row.ConsumedAtUtc)throw unready();
        // Every proof field is emitted from the one-use UPDATE OUTPUT row, never from the request.
        return {status:"CONSUMED" as const,verified:true as const,...storedIdentity(row),
          inboundAtMs:row.InboundAtUtc.getTime(),consumedAtMs:row.ConsumedAtUtc.getTime()};
      }
      const pending=await trx.query<{ChallengeID:string}>(`SELECT ChallengeID FROM dbo.TblCutClubMessageConfirmationV2 WITH (UPDLOCK,HOLDLOCK)
        WHERE ${match} AND Status='PENDING' AND ExpiresAtUtc>SYSUTCDATETIME();`,params);
      if(pending.recordset.length===1)return {status:"PENDING" as const,verified:false as const};
      throw invalid();
    });
  }
  return {start,accept,consume};
}
/** Production assembly can only resolve reviewed, signed persisted receiver
 * mapping via the authenticated integration. There is no public arbitrary-pair factory. */
export async function capabilityProductionMessageConfirmationV2(integration:Integration,tenantId:string){
  if(!isMessageConfirmationV2Available())throw unready();
  const {pair}=await resolveProductionReceiverForIntegration(integration,tenantId);
  const {tenantId:verifiedTenant,...scope}=pair;
  return {available:true as const,tenantId:verifiedTenant,scope};
}
export async function startProductionMessageConfirmationV2(input:V2StartInput){
  if(!isMessageConfirmationV2Available())throw unready();
  const {pair,binding}=await resolveProductionReceiverForIntegration(input.integration,input.tenantId);
  return createDraft(pair,binding).start(input);
}
export async function consumeProductionMessageConfirmationV2(input:V2ConsumeInput){
  if(!isMessageConfirmationV2Available())throw unready();
  const {pair,binding}=await resolveProductionReceiverForIntegration(input.integration,input.tenantId);
  return createDraft(pair,binding).consume(input);
}
export async function acceptProductionMessageConfirmationV2(channel:ConfirmationChannel,event:ConfirmationInbound){
  if(!isMessageConfirmationV2Available())return false;
  const {pair,binding}=await resolveProductionReceiverForInbound(channel);
  return createDraft(pair,binding).accept(channel,event);
}
/** Test-only assembly. Not imported or callable by the production HTTP path. */
export function createIsolatedV2Draft(pair:V2Pair) {
  if(process.env.NODE_ENV!=="test"||process.env.DRVO_TEST_ISOLATED_DB!=="1"||
    process.env.DB_NAME!=="cut_club_message_test_ci"||process.env.DB_SERVER!=="localhost")throw unready();
  return createDraft(pair);
}
