import { randomUUID } from "node:crypto";
import { query, sql } from "@/lib/db";
import type { LiveTestChallenge, LiveTestEvidence } from "@/modules/channels/live-test-proof";

export type LiveTestGenerationJob = {
  jobId: string; challenge: LiveTestChallenge; evidence: LiveTestEvidence;
};

/** One irreversible generation claim; no retries after a crash or ambiguous provider call. */
export async function claimNextLiveTestGeneration():Promise<LiveTestGenerationJob|null>{
  const id=randomUUID();
  const result=await query<{ChallengeJson:string;EvidenceJson:string}>(`
    ;WITH candidate AS (
      SELECT TOP(1) a.Token FROM dbo.TblWhatsAppLiveTestAttempt a WITH (UPDLOCK,ROWLOCK)
      JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
      WHERE a.ExpiresAtUtc>DATEADD(second,15,SYSUTCDATETIME())
        AND a.AiGenerationJobID IS NULL
        AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.ingestedMessageId') IS NOT NULL
        AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.providerId') IS NOT NULL
        AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.providerId')=JSON_VALUE(a.EvidenceJson,'$.diagnosticSend.providerId')
        AND JSON_VALUE(a.EvidenceJson,'$.customerReceive.live')='true'
      ORDER BY a.CreatedAtUtc
    )
    UPDATE a SET AiGenerationJobID=@jobId,AiGenerationClaimedAtUtc=SYSUTCDATETIME(),AiGenerationStatus='PROCESSING'
    OUTPUT inserted.ChallengeJson,inserted.EvidenceJson
    FROM dbo.TblWhatsAppLiveTestAttempt a JOIN candidate c ON c.Token=a.Token
    WHERE a.AiGenerationJobID IS NULL;`,
    [{name:"jobId",type:sql.UniqueIdentifier,value:id}]);
  const row=result.recordset[0];
  return row?{jobId:id,challenge:JSON.parse(row.ChallengeJson),evidence:JSON.parse(row.EvidenceJson)}:null;
}

export async function finishLiveTestGeneration(job:LiveTestGenerationJob,outcome:
  {status:"GENERATED";text:string;model:string;agentId:string;enabledAt:Date}|{status:"BLOCKED"|"FAILED";code:string}):Promise<boolean>{
  const generated=outcome.status==="GENERATED";
  const result=await query<{Token:string}>(`
    UPDATE a SET AiGenerationStatus=@status,AiGeneratedAtUtc=CASE WHEN @status='GENERATED' THEN SYSUTCDATETIME() ELSE NULL END,
      AiGeneratedModel=@model,AiGeneratedReply=@reply,AiGenerationError=@error,
      AiGenerationAgentID=@agentId,AiGenerationEnabledAtUtc=@enabledAt
    OUTPUT inserted.Token
    FROM dbo.TblWhatsAppLiveTestAttempt a JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
    WHERE a.Token=@token AND a.BusinessID=@businessId AND a.AiGenerationJobID=@jobId
      AND a.AiGenerationStatus='PROCESSING' AND a.ExpiresAtUtc>SYSUTCDATETIME()`,
    [{name:"token",type:sql.Char(48),value:job.challenge.token},
     {name:"businessId",type:sql.UniqueIdentifier,value:job.challenge.businessId},
     {name:"jobId",type:sql.UniqueIdentifier,value:job.jobId},
     {name:"status",type:sql.VarChar(16),value:outcome.status},
     {name:"model",type:sql.NVarChar(128),value:generated?outcome.model.slice(0,128):null},
     {name:"reply",type:sql.NVarChar(1200),value:generated?outcome.text.slice(0,1200):null},
     {name:"error",type:sql.VarChar(64),value:generated?null:outcome.code.slice(0,64)},
     {name:"agentId",type:sql.UniqueIdentifier,value:generated?outcome.agentId:null},
     {name:"enabledAt",type:sql.DateTime2,value:generated?outcome.enabledAt:null}]);
  return !!result.recordset[0];
}
