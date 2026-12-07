import { query,sql } from "@/lib/db";
import { getLiveTestAttempt,saveLiveTestEvidence } from "./live-test-attempt-repository";
import type { LiveTestChallenge,LiveTestEvidence } from "./live-test-proof";
import type { DiagnosticReplyClaim } from "./live-test-reply-policy";

type Row={ChallengeJson:string;EvidenceJson:string;AiGenerationJobID:string;AiGeneratedAtUtc:Date;AiGeneratedModel:string;AiGeneratedReply:string;
 AiReplyClaimedAtUtc:Date;AiGenerationAgentID:string;AiGenerationEnabledAtUtc:Date};
const projection="a.ChallengeJson,a.EvidenceJson,a.AiGenerationJobID,a.AiGeneratedAtUtc,a.AiGeneratedModel,a.AiGeneratedReply,a.AiReplyClaimedAtUtc,a.AiGenerationAgentID,a.AiGenerationEnabledAtUtc";
export type ReplyClaim=DiagnosticReplyClaim & {jobId:string;generatedAt:number;model:string;triggerId:string;agentId:string;enabledAt:number};
function map(row:Row|undefined):ReplyClaim|null{
  if(!row?.AiReplyClaimedAtUtc||!row.AiGeneratedAtUtc||!row.AiGeneratedReply||!row.AiGenerationAgentID||!row.AiGenerationEnabledAtUtc)return null;
  const e=JSON.parse(row.EvidenceJson) as LiveTestEvidence;
  if(!e.customerReceive?.ingestedMessageId)return null;
  return {challenge:JSON.parse(row.ChallengeJson) as LiveTestChallenge,text:row.AiGeneratedReply,
    claimedAt:row.AiReplyClaimedAtUtc.getTime(),providerId:e.aiJob?.outboundProviderId??null,
    jobId:row.AiGenerationJobID,generatedAt:row.AiGeneratedAtUtc.getTime(),model:row.AiGeneratedModel,
    triggerId:e.customerReceive.ingestedMessageId,agentId:row.AiGenerationAgentID,enabledAt:row.AiGenerationEnabledAtUtc.getTime()};
}
export async function claimLiveTestReply(businessId:string,token:string,jobId:string):Promise<ReplyClaim|null>{
  const r=await query<Row>(`
    UPDATE a SET AiReplyClaimedAtUtc=SYSUTCDATETIME()
    OUTPUT inserted.ChallengeJson,inserted.EvidenceJson,inserted.AiGenerationJobID,inserted.AiGeneratedAtUtc,inserted.AiGeneratedModel,
      inserted.AiGeneratedReply,inserted.AiReplyClaimedAtUtc,inserted.AiGenerationAgentID,inserted.AiGenerationEnabledAtUtc
    FROM dbo.TblWhatsAppLiveTestAttempt a JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
    WHERE a.BusinessID=@businessId AND a.Token=@token AND a.AiGenerationJobID=@jobId
      AND a.AiGenerationStatus='GENERATED' AND a.AiReplyClaimedAtUtc IS NULL
      AND a.ExpiresAtUtc>DATEADD(second,10,SYSUTCDATETIME())
      AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.ingestedMessageId') IS NOT NULL
      AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.providerId')=JSON_VALUE(a.EvidenceJson,'$.diagnosticSend.providerId')`,
    [{name:"businessId",type:sql.UniqueIdentifier,value:businessId},{name:"token",type:sql.Char(48),value:token},{name:"jobId",type:sql.UniqueIdentifier,value:jobId}]);
  return map(r.recordset[0]);
}
export async function findRetainedLiveTestReply(token:string):Promise<ReplyClaim|null>{
  if(!/^[a-f0-9]{48}$/.test(token))return null;
  const r=await query<Row>(`SELECT ${projection} FROM dbo.TblWhatsAppLiveTestAttempt a
    WHERE a.Token=@token AND a.AiReplyClaimedAtUtc IS NOT NULL AND a.ExpiresAtUtc>DATEADD(day,-7,SYSUTCDATETIME())`,
    [{name:"token",type:sql.Char(48),value:token}]);
  return map(r.recordset[0]);
}
export async function recordLiveTestReplySent(claim:ReplyClaim,providerId:string):Promise<boolean>{
  if(!providerId.trim()||providerId.length>256)return false;
  const c=claim.challenge;
  for(let i=0;i<3;i++){
    const attempt=await getLiveTestAttempt(c.businessId,c.token);
    if(!attempt || attempt.evidence.customerReceive?.ingestedMessageId!==claim.triggerId)return false;
    if(attempt.evidence.aiJob)return attempt.evidence.aiJob.outboundProviderId===providerId;
    const e={...attempt.evidence,aiJob:{businessId:c.businessId,channelConnectionId:c.channelConnectionId,
      triggerMessageId:claim.triggerId,jobId:claim.jobId,status:"SENT",generatedAt:claim.generatedAt,
      completedAt:Date.now(),generatedModel:claim.model,outboundProviderId:providerId}};
    if(await saveLiveTestEvidence(attempt,e))return true;
  }
  return false;
}
