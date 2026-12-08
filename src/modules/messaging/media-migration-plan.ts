import {query,sql} from "@/lib/db";
import {MAX_MEDIA_BYTES,validMediaKey} from "./media-storage";
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const MEDIA_MIGRATION_BATCH=10;
type Row={MessageID:string;MediaStorageKey:string;MediaStorageBackend:string|null;MediaSizeBytes:number|null;Digest:string|null;MediaStoredAtUtc:Date|null;Current:number;Visible:number;Expired:number;Shared:number;Queued:number};
export type CopyCandidate={messageId:string;key:string;size:number;sha256:string};
export function classifyMigrationRow(r:Row){
 if(!uuid.test(r.MessageID))throw Error("MIGRATION_SAMPLE_INVALID");
 if(r.Expired!==0||r.Current!==1||r.Visible!==1)return {state:"PRIVACY_BLOCKED" as const};
 if(r.Shared!==0||r.Queued!==0)return {state:"REFERENCE_CONFLICT" as const};
 if(r.MediaStorageBackend!==null&&r.MediaStorageBackend!=="LOCAL")return {state:"BACKEND_UNSUPPORTED" as const};
 if(!validMediaKey(r.MediaStorageKey)||r.MediaSizeBytes===null||!Number.isSafeInteger(r.MediaSizeBytes)||r.MediaSizeBytes<1||r.MediaSizeBytes>MAX_MEDIA_BYTES||
  !r.Digest||!/^[a-f0-9]{64}$/.test(r.Digest)||!(r.MediaStoredAtUtc instanceof Date)||!Number.isFinite(r.MediaStoredAtUtc.getTime()))return {state:"EVIDENCE_MISSING" as const};
 return {state:"CANDIDATE_ONLY" as const,candidate:{messageId:r.MessageID.toLowerCase(),key:r.MediaStorageKey,size:r.MediaSizeBytes,sha256:r.Digest}};
}
// Internal read-only planning page, not a copy authorization. SQL Server
// GUID ordering is used for the cursor. No identifiers are logged or exposed
// through a route. The caller must revalidate all state before any future copy.
export async function planMediaMigrationBatch(businessId:string,after:string|null=null){
 if(!uuid.test(businessId)||(after!==null&&!uuid.test(after)))throw Error("INVALID_MIGRATION_SCOPE");
 const r=await query<Row>(`
 WITH Candidate AS (
   SELECT TOP(11) m.MessageID,m.BusinessID,m.ConversationID,m.MediaStorageKey,m.MediaStorageBackend,m.MediaSizeBytes,m.MediaSha256,m.MediaStoredAtUtc,m.MediaExpiredAtUtc,m.PrivacyPurgedAtUtc
   FROM dbo.TblMessage m
   WHERE m.BusinessID=@businessId AND m.MediaStorageKey IS NOT NULL AND (@after IS NULL OR m.MessageID>@after)
   AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
   ORDER BY m.MessageID
 )
 SELECT c.MessageID,c.MediaStorageKey,c.MediaStorageBackend,TRY_CONVERT(int,c.MediaSizeBytes) MediaSizeBytes,
 LOWER(CONVERT(varchar(64),c.MediaSha256,2)) Digest,c.MediaStoredAtUtc,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.VwPrivacyCurrentMessage m WHERE m.BusinessID=c.BusinessID AND m.MessageID=c.MessageID) THEN 1 ELSE 0 END [Current],
 CASE WHEN EXISTS(SELECT 1 FROM dbo.VwPrivacyVisibleConversation v WHERE v.BusinessID=c.BusinessID AND v.ConversationID=c.ConversationID) THEN 1 ELSE 0 END Visible,
 CASE WHEN c.MediaExpiredAtUtc IS NOT NULL OR c.PrivacyPurgedAtUtc IS NOT NULL THEN 1 ELSE 0 END Expired,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.TblMessage m WHERE m.MediaStorageKey=c.MediaStorageKey AND m.MessageID<>c.MessageID) THEN 1 ELSE 0 END Shared,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.TblWhatsAppMediaPurge q WHERE q.StorageKey=c.MediaStorageKey) THEN 1 ELSE 0 END Queued
 FROM Candidate c ORDER BY c.MessageID OPTION(MAXDOP 1)`,
 [{name:"businessId",type:sql.UniqueIdentifier,value:businessId},{name:"after",type:sql.UniqueIdentifier,value:after}]);
 if(r.recordset.length>MEDIA_MIGRATION_BATCH+1)throw Error("MIGRATION_SAMPLE_INVALID");
 const page=r.recordset.slice(0,MEDIA_MIGRATION_BATCH);
 const counts={CANDIDATE_ONLY:0,PRIVACY_BLOCKED:0,REFERENCE_CONFLICT:0,BACKEND_UNSUPPORTED:0,EVIDENCE_MISSING:0};
 const candidates:CopyCandidate[]=[];
 for(const row of page){
  const result=classifyMigrationRow(row);counts[result.state]++;
  if(result.state==="CANDIDATE_ONLY")candidates.push(result.candidate);
 }
 return {mode:"PLAN_ONLY" as const,sampledRows:page.length,counts,candidates,
  nextAfter:r.recordset.length>MEDIA_MIGRATION_BATCH?page.at(-1)!.MessageID.toLowerCase():null,
  copyAuthorized:false as const,manifestSwitchAuthorized:false as const,sourceDeleteAuthorized:false as const};
}
