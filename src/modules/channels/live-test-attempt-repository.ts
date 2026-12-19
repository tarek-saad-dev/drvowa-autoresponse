import { query, sql, withTransaction, type QueryInput } from "@/lib/db";
import { ConflictError } from "@/lib/tenancy/errors";
import { RateLimitError } from "@/lib/security/rate-limit";
import type { LiveTestChallenge, LiveTestEvidence } from "./live-test-proof";

type AttemptRow = { PublicID:string; ChallengeJson: string; EvidenceJson: string; Revision: number;
  OutboundClaimedAtUtc: Date | null; InboundClaimedAtUtc: Date | null };
export type LiveTestAttempt = { publicId:string; challenge: LiveTestChallenge; evidence: LiveTestEvidence; revision: number;
  outboundClaimedAt: number | null; inboundClaimedAt: number | null };
const projection = "a.PublicID,a.ChallengeJson,a.EvidenceJson,a.Revision,a.OutboundClaimedAtUtc,a.InboundClaimedAtUtc";
function map(row: AttemptRow | undefined): LiveTestAttempt | null {
  if (!row) return null;
  return {publicId:row.PublicID,challenge:JSON.parse(row.ChallengeJson) as LiveTestChallenge,
    evidence:JSON.parse(row.EvidenceJson) as LiveTestEvidence,revision:row.Revision,
    outboundClaimedAt:row.OutboundClaimedAtUtc?.getTime() ?? null,
    inboundClaimedAt:row.InboundClaimedAtUtc?.getTime() ?? null};
}
const tokenInput = (token: string): QueryInput => ({name:"token",type:sql.Char(48),value:token});
const businessInput = (businessId: string): QueryInput => ({name:"businessId",type:sql.UniqueIdentifier,value:businessId});
const revisionInput = (revision: number): QueryInput => ({name:"revision",type:sql.Int,value:revision});

/** No network I/O under this short global transaction lock. Bounded pilot capacity. */
export async function createLiveTestAttempt(challenge: LiveTestChallenge): Promise<LiveTestAttempt> {
  return withTransaction(async trx => {
    const lock = await trx.query<{lockStatus:number}>(
      `DECLARE @lockStatus int;
      EXEC @lockStatus=sys.sp_getapplock @Resource=N'drvo:whatsapp-live-test:start',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=3000;
      SELECT @lockStatus AS lockStatus;`);
    if ((lock.recordset[0]?.lockStatus ?? -1)<0) throw new ConflictError("LIVE_TEST_BUSY");
    // Only expired synthetic records, bounded work; never touch real conversations.
    await trx.execute("DELETE TOP (200) FROM dbo.TblWhatsAppLiveTestAttempt WHERE ExpiresAtUtc<DATEADD(day,-7,SYSUTCDATETIME())");
    const counts=await trx.query<{Active:number;Recent:number;Total:number;Latest:Date|null}>(
      `SELECT COUNT(CASE WHEN ExpiresAtUtc>SYSUTCDATETIME() THEN 1 END) AS Active,
        COUNT(CASE WHEN BusinessID=@businessId AND CreatedAtUtc>DATEADD(hour,-1,SYSUTCDATETIME()) THEN 1 END) AS Recent,
        COUNT(*) AS Total,
        MAX(CASE WHEN BusinessID=@businessId THEN CreatedAtUtc END) AS Latest
      FROM dbo.TblWhatsAppLiveTestAttempt`,[businessInput(challenge.businessId)]);
    const c=counts.recordset[0];
    if (!c || c.Active>=10 || c.Total>=10000) throw new RateLimitError(90);
    const own=await trx.query<{Active:number}>(
      "SELECT COUNT(*) AS Active FROM dbo.TblWhatsAppLiveTestAttempt WHERE BusinessID=@businessId AND ExpiresAtUtc>SYSUTCDATETIME()",[businessInput(challenge.businessId)]);
    if ((own.recordset[0]?.Active ?? 0)>0) throw new ConflictError("LIVE_TEST_ALREADY_RUNNING");
    if (c.Recent>=3) throw new RateLimitError(3600);
    if (c.Latest && challenge.startedAt-c.Latest.getTime()<60_000) throw new RateLimitError(60);
    const inserted=await trx.query<AttemptRow>(
      `INSERT dbo.TblWhatsAppLiveTestAttempt(Token,BusinessID,ChannelConnectionID,ConfigRevision,ChallengeJson,CreatedAtUtc,ExpiresAtUtc)
      OUTPUT inserted.PublicID,inserted.ChallengeJson,inserted.EvidenceJson,inserted.Revision,inserted.OutboundClaimedAtUtc,inserted.InboundClaimedAtUtc
      SELECT @token,@businessId,@channelId,@configRevision,@challenge,@created,@expires
      FROM dbo.TblWhatsAppLiveTestConfig WITH (UPDLOCK,HOLDLOCK)
      WHERE ConfigID=1 AND Enabled=1 AND Revision=@configRevision AND PhoneE164=@phone AND @expires>SYSUTCDATETIME()`,
      [tokenInput(challenge.token),businessInput(challenge.businessId),
       {name:"channelId",type:sql.UniqueIdentifier,value:challenge.channelConnectionId},
       {name:"configRevision",type:sql.Int,value:challenge.configRevision},
       {name:"challenge",type:sql.NVarChar(4000),value:JSON.stringify(challenge)},
       {name:"created",type:sql.DateTime2,value:new Date(challenge.startedAt)},
       {name:"expires",type:sql.DateTime2,value:new Date(challenge.expiresAt)},
       {name:"phone",type:sql.VarChar(16),value:challenge.diagnostic.phone}]);
    const attempt=map(inserted.recordset[0]);
    if (!attempt) throw new ConflictError("LIVE_TEST_CONFIG_CHANGED");
    return attempt;
  });
}

/** Tenant-scoped access for future authenticated status endpoint. */
export async function getLiveTestAttempt(businessId:string,token:string):Promise<LiveTestAttempt|null>{
  const result=await query<AttemptRow>(
    `SELECT ${projection} FROM dbo.TblWhatsAppLiveTestAttempt a WHERE a.BusinessID=@businessId AND a.Token=@token`,
    [businessInput(businessId),tokenInput(token)]);
  return map(result.recordset[0]);
}

/** Only the trusted runtime ingest adapter may look up a nonce without a tenant ID. */
export async function findActiveLiveTestAttempt(token:string):Promise<LiveTestAttempt|null>{
  if(!/^[a-f0-9]{48}$/.test(token))return null;
  const result=await query<AttemptRow>(
    `SELECT ${projection} FROM dbo.TblWhatsAppLiveTestAttempt a
     JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
     WHERE a.Token=@token AND a.ExpiresAtUtc>SYSUTCDATETIME()`,[tokenInput(token)]);
  return map(result.recordset[0]);
}

/** Claim before sending. Never retry an ambiguous send automatically. */
export async function claimLiveTestSend(attempt:LiveTestAttempt,direction:"outbound"|"inbound"):Promise<LiveTestAttempt|null>{
  const column=direction==="outbound"?"OutboundClaimedAtUtc":"InboundClaimedAtUtc";
  const result=await query<AttemptRow>(
    `UPDATE a SET ${column}=SYSUTCDATETIME(),Revision=a.Revision+1
     OUTPUT inserted.PublicID,inserted.ChallengeJson,inserted.EvidenceJson,inserted.Revision,inserted.OutboundClaimedAtUtc,inserted.InboundClaimedAtUtc
     FROM dbo.TblWhatsAppLiveTestAttempt a JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
     WHERE a.Token=@token AND a.BusinessID=@businessId AND a.Revision=@revision
       AND a.ExpiresAtUtc>SYSUTCDATETIME() AND a.${column} IS NULL`,
    [tokenInput(attempt.challenge.token),businessInput(attempt.challenge.businessId),revisionInput(attempt.revision)]);
  return map(result.recordset[0]);
}

/** Compare-and-swap: a delayed callback cannot overwrite a different concurrent observation. */
export async function saveLiveTestEvidence(attempt:LiveTestAttempt,evidence:LiveTestEvidence):Promise<boolean>{
  const json=JSON.stringify(evidence);
  if(json.length>12000)throw new Error("LIVE_TEST_EVIDENCE_TOO_LARGE");
  const result=await query<{Revision:number}>(
    `UPDATE a SET EvidenceJson=@evidence,Revision=a.Revision+1 OUTPUT inserted.Revision
      FROM dbo.TblWhatsAppLiveTestAttempt a JOIN dbo.TblWhatsAppLiveTestConfig c ON c.ConfigID=1 AND c.Enabled=1 AND c.Revision=a.ConfigRevision
      WHERE a.Token=@token AND a.BusinessID=@businessId AND a.Revision=@revision AND a.ExpiresAtUtc>SYSUTCDATETIME()`,
    [tokenInput(attempt.challenge.token),businessInput(attempt.challenge.businessId),revisionInput(attempt.revision),
     {name:"evidence",type:sql.NVarChar(sql.MAX),value:json}]);
  return !!result.recordset[0];
}

/** Lookup solely for exact synthetic-message isolation, not readiness proof. */
export async function findRetainedLiveTestAttempt(token:string):Promise<LiveTestAttempt|null>{
  if(!/^[a-f0-9]{48}$/.test(token))return null;
  const result=await query<AttemptRow>(
    `SELECT ${projection} FROM dbo.TblWhatsAppLiveTestAttempt a
     WHERE a.Token=@token AND a.ExpiresAtUtc>DATEADD(day,-7,SYSUTCDATETIME())`,[tokenInput(token)]);
  return map(result.recordset[0]);
}

/** Public UUID is not the secret WhatsApp challenge nonce. Tenant fence is mandatory. */
export async function getLiveTestAttemptByPublicId(businessId:string,publicId:string):Promise<LiveTestAttempt|null>{
 const result=await query<AttemptRow>(
   `SELECT ${projection} FROM dbo.TblWhatsAppLiveTestAttempt a WHERE a.BusinessID=@businessId AND a.PublicID=@publicId`,
   [businessInput(businessId),{name:"publicId",type:sql.UniqueIdentifier,value:publicId}]);
 return map(result.recordset[0]);
}

/** Bounded retention of synthetic attempts only. Invoked by existing worker audit. */
export async function pruneExpiredLiveTestAttempts():Promise<number>{
 const result=await query<{Removed:number}>(`
   DELETE TOP (200) FROM dbo.TblWhatsAppLiveTestAttempt
   WHERE ExpiresAtUtc<DATEADD(day,-7,SYSUTCDATETIME());
   SELECT @@ROWCOUNT AS Removed;`);
 return Number(result.recordset[0]?.Removed??0);
}
