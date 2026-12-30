import { randomUUID } from "node:crypto";
import { query, sql, withTransaction } from "@/lib/db";
import { RateLimitError } from "@/lib/security/rate-limit";
import { getChannelConnection } from "@/modules/channels/repository";
import type { Integration } from "@/types/domain";
import { normalizeOtpPhone } from "./crypto";
import { OtpApiError } from "./service";
import {isMessageConfirmationV2Available} from "./message-confirmation-v2-admission";
import {isMessageConfirmationV1Available} from "./message-confirmation-v1-admission";
import {
  collectLiveConfirmationEvidence, confirmationMessage, confirmationReferenceDigest,
  createConfirmationReference, type ConfirmationChannel, type ConfirmationInbound,
} from "./message-confirmation-policy";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const equalId=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
export type MessageConfirmationPurpose="LOGIN"|"CUT_CLUB_SIGNUP";
type Config={businessId:string;integrationId:string;channelConnectionId:string;destinationPhone:string};

export function messageConfirmationConfig(env:Record<string,string|undefined>=process.env):Config|null {
  if(!isMessageConfirmationV1Available()||isMessageConfirmationV2Available())return null; // V1 hard OFF and future reviewed V2 admission mutually exclusive
  const businessId=env.CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID?.trim();
  const integrationId=env.CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID?.trim();
  const channelConnectionId=env.CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID?.trim();
  const destinationPhone=env.CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE?.trim();
  if(env.CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED!=="true"||
    !businessId||!UUID.test(businessId)||!integrationId||!UUID.test(integrationId)||
    !channelConnectionId||!UUID.test(channelConnectionId)||!destinationPhone||!/^[1-9]\d{7,14}$/.test(destinationPhone))return null;
  return {businessId,integrationId,channelConnectionId,destinationPhone};
}
export function isPinnedConfirmationIntegration(config:Config|null, integration:Pick<Integration,"businessId"|"integrationId"|"type"|"status">|{
  businessId:string;integrationId:string;type:string;status:string
}):boolean {
  return !!config&&integration.type==="DRVO_ERP"&&integration.status==="ACTIVE"&&
    equalId(config.businessId,integration.businessId)&&equalId(config.integrationId,integration.integrationId);
}
const unready=()=>new OtpApiError("MESSAGE_CONFIRMATION_UNAVAILABLE",503,"Message confirmation is unavailable");
const invalid=()=>new OtpApiError("MESSAGE_CONFIRMATION_EXPIRED_OR_USED",410,"Message confirmation expired or already used");
function phoneAndPurpose(phoneRaw:string,purpose:unknown):{phone:string;purpose:MessageConfirmationPurpose} {
  const phone=normalizeOtpPhone(phoneRaw);
  if(!phone||(purpose!=="LOGIN"&&purpose!=="CUT_CLUB_SIGNUP"))throw new OtpApiError("INVALID_REQUEST",400,"Invalid login request");
  return {phone,purpose};
}
async function scope(integration:Integration):Promise<ConfirmationChannel&{integrationId:string;destinationPhone:string}> {
  const config=messageConfirmationConfig();
  if(!config||!isPinnedConfirmationIntegration(config,integration))throw unready();
  const connection=await getChannelConnection({businessId:integration.businessId,channelConnectionId:config.channelConnectionId});
  if(!connection||!connection.isActive||connection.status!=="ACTIVE"||!connection.externalAccountKey||
    !equalId(connection.businessId,config.businessId)||!equalId(connection.channelConnectionId,config.channelConnectionId))throw unready();
  return {businessId:connection.businessId,channelConnectionId:connection.channelConnectionId,
    accountKey:connection.externalAccountKey,integrationId:integration.integrationId,destinationPhone:config.destinationPhone};
}
const uuidParam=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const textParam=(name:string,value:string,length:number)=>({name,type:sql.NVarChar(length),value});
function scopeParams(s:ConfirmationChannel&{integrationId:string}) {
  return [uuidParam("businessId",s.businessId),uuidParam("integrationId",s.integrationId),
    uuidParam("channelId",s.channelConnectionId),textParam("accountKey",s.accountKey,256)];
}
const scopeSql="BusinessID=@businessId AND IntegrationID=@integrationId AND ChannelConnectionID=@channelId AND ExternalAccountKey=@accountKey";

export async function startMessageConfirmation(input:{integration:Integration;phone:string;purpose:MessageConfirmationPurpose;requestId:string}) {
  const s=await scope(input.integration);
  const {phone,purpose}=phoneAndPurpose(input.phone,input.purpose);
  if(!UUID.test(input.requestId))throw new OtpApiError("INVALID_REQUEST",400,"Invalid login request");
  const challengeId=randomUUID(),reference=createConfirmationReference(),digest=confirmationReferenceDigest(s,phone,reference);
  const expires=await withTransaction(async trx=>{
    const lock=await trx.query<{lockStatus:number}>(`
      DECLARE @lockStatus INT; EXEC @lockStatus=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',
      @LockOwner='Transaction',@LockTimeout=10000; SELECT @lockStatus AS lockStatus;`,
      [textParam("resource","drvo:message-confirm:"+s.businessId,128)]);
    if((lock.recordset[0]?.lockStatus??-1)<0)throw unready();
    const params=[...scopeParams(s),textParam("phone",phone,20),textParam("purpose",purpose,24),uuidParam("requestId",input.requestId)];
    const recent=await trx.query<{RequestCount:number;HourCount:number;TooRecent:number;BusinessHour:number;Duplicate:number}>(`
      SELECT (SELECT COUNT(*) FROM dbo.TblCutClubMessageConfirmation WHERE BusinessID=@businessId AND PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(HOUR,-24,SYSUTCDATETIME())) AS RequestCount,
        (SELECT COUNT(*) FROM dbo.TblCutClubMessageConfirmation WHERE BusinessID=@businessId AND PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(HOUR,-1,SYSUTCDATETIME())) AS HourCount,
        (SELECT COUNT(*) FROM dbo.TblCutClubMessageConfirmation WHERE BusinessID=@businessId AND PhoneNormalized=@phone AND CreatedAtUtc>DATEADD(SECOND,-15,SYSUTCDATETIME())) AS TooRecent,
        (SELECT COUNT(*) FROM dbo.TblCutClubMessageConfirmation WHERE BusinessID=@businessId AND CreatedAtUtc>DATEADD(HOUR,-1,SYSUTCDATETIME())) AS BusinessHour,
        (SELECT COUNT(*) FROM dbo.TblCutClubMessageConfirmation WHERE IntegrationID=@integrationId AND RequestID=@requestId) AS Duplicate;`,params);
    const counts=recent.recordset[0];
    if(!counts)throw unready();
    if(counts.Duplicate)throw new OtpApiError("REQUEST_ID_CONFLICT",409,"Request already started");
    if(counts.TooRecent||counts.HourCount>=3||counts.RequestCount>=10||counts.BusinessHour>=100)throw new RateLimitError(counts.TooRecent?15:3600);
    const inserted=await trx.query<{ExpiresAtUtc:Date}>(`
      DECLARE @now DATETIME2=SYSUTCDATETIME();
      INSERT dbo.TblCutClubMessageConfirmation(ChallengeID,BusinessID,IntegrationID,ChannelConnectionID,ExternalAccountKey,RequestID,PhoneNormalized,Purpose,ReferenceDigest,Status,CreatedAtUtc,ExpiresAtUtc)
        OUTPUT INSERTED.ExpiresAtUtc
      VALUES(@challengeId,@businessId,@integrationId,@channelId,@accountKey,@requestId,@phone,@purpose,@digest,'PENDING',@now,DATEADD(SECOND,120,@now));`,
      [...params,uuidParam("challengeId",challengeId),textParam("digest",digest,64)]);
    if(inserted.recordset.length!==1)throw unready();
    return inserted.recordset[0].ExpiresAtUtc;
  });
  return {challengeId,expiresAtUtc:expires.toISOString(),destinationPhone:s.destinationPhone,message:confirmationMessage(reference)};
}

/** Called only by the already authenticated live runtime inbound path. No browser route accepts proof. */
export async function acceptMessageConfirmation(channel:ConfirmationChannel,event:ConfirmationInbound):Promise<boolean> {
  const config=messageConfirmationConfig();
  if(!config||!equalId(config.businessId,channel.businessId)||!equalId(config.channelConnectionId,channel.channelConnectionId))return false;
  const evidence=collectLiveConfirmationEvidence(channel,event,new Date());
  if(!evidence)return false;
  const result=await withTransaction(async trx=>{
    return trx.query<{ChallengeID:string}>(`
      UPDATE c WITH (UPDLOCK,HOLDLOCK)
      SET Status='CONFIRMED',ConfirmedAtUtc=SYSUTCDATETIME(),InboundProviderMessageID=@messageId
      OUTPUT INSERTED.ChallengeID
      FROM dbo.TblCutClubMessageConfirmation c
      WHERE ${scopeSql} AND PhoneNormalized=@phone AND ReferenceDigest=@digest AND Status='PENDING'
        AND ExpiresAtUtc>SYSUTCDATETIME() AND @occurredAt>=CreatedAtUtc AND @occurredAt<ExpiresAtUtc
        AND NOT EXISTS(SELECT 1 FROM dbo.TblCutClubMessageConfirmation prior WITH (UPDLOCK,HOLDLOCK)
          WHERE prior.ChannelConnectionID=@channelId AND prior.InboundProviderMessageID=@messageId);`,
      [...scopeParams({...channel,integrationId:config.integrationId}),textParam("phone",evidence.phoneNormalized,20),textParam("digest",evidence.referenceDigest,64),
        textParam("messageId",evidence.providerMessageId,256),{name:"occurredAt",type:sql.DateTime2,value:evidence.occurredAtUtc}]);
  });
  return result.recordset.length===1;
}

/** Only the authenticated paired integration can claim an unexpired confirmed challenge; exactly one successful caller. */
export async function consumeMessageConfirmation(input:{integration:Integration;challengeId:string;phone:string;purpose:MessageConfirmationPurpose}) {
  const s=await scope(input.integration);
  const {phone,purpose}=phoneAndPurpose(input.phone,input.purpose);
  if(!UUID.test(input.challengeId))throw invalid();
  const result=await withTransaction(async trx=>{
    const params=[...scopeParams(s),uuidParam("challengeId",input.challengeId),textParam("phone",phone,20),textParam("purpose",purpose,24)];
    const consumed=await trx.query<{PhoneNormalized:string;Purpose:MessageConfirmationPurpose}>(`
      UPDATE dbo.TblCutClubMessageConfirmation WITH (UPDLOCK,HOLDLOCK)
      SET Status='CONSUMED',ConsumedAtUtc=SYSUTCDATETIME()
      OUTPUT INSERTED.PhoneNormalized,INSERTED.Purpose
      WHERE ${scopeSql} AND ChallengeID=@challengeId AND PhoneNormalized=@phone AND Purpose=@purpose
        AND Status='CONFIRMED' AND ConfirmedAtUtc IS NOT NULL AND InboundProviderMessageID IS NOT NULL
        AND ExpiresAtUtc>SYSUTCDATETIME() AND ConsumedAtUtc IS NULL;`,params);
    if(consumed.recordset.length===1)return {status:"VERIFIED" as const,verified:true as const,phoneNormalized:consumed.recordset[0].PhoneNormalized,purpose:consumed.recordset[0].Purpose};
    const pending=await trx.query<{ChallengeID:string}>(`SELECT ChallengeID FROM dbo.TblCutClubMessageConfirmation WITH (UPDLOCK,HOLDLOCK)
      WHERE ${scopeSql} AND ChallengeID=@challengeId AND PhoneNormalized=@phone AND Purpose=@purpose
      AND Status='PENDING' AND ExpiresAtUtc>SYSUTCDATETIME();`,params);
    if(pending.recordset.length===1)return {status:"PENDING" as const,verified:false as const};
    return null;
  });
  if(!result)throw invalid();
  return result;
}
