import {query,sql} from "@/lib/db";
import {previewExpirationBatch} from "./expiration-batch-preview";
const intervalMs=15*60_000;
type Target={BusinessID:string};
// Cursor is process-local and never logged. No durable state, policy mutation,
// file reads/deletes, new timers or new services.
export function createIndependentExpirationShadow({now=Date.now,enabled=()=>process.env.DRVO_INDEPENDENT_EXPIRATION_SHADOW==="true"}={}){
 let cursor:string|null=null,busy=false,nextAt=0;
 async function tick(){
  if(!enabled()||busy||now()<nextAt)return null;
  busy=true;nextAt=now()+intervalMs;
  try{
   const result=await query<Target>(`
     SELECT TOP(1) p.BusinessID
     FROM dbo.TblWhatsAppRetentionPreference p
     WHERE (@after IS NULL OR p.BusinessID>@after)
       AND p.IndependentPolicyVersion IS NOT NULL AND p.IndependentIntentAtUtc IS NOT NULL
       AND p.AutomaticEnabledAtUtc IS NULL AND (p.PlannedTextDays IS NOT NULL OR p.PlannedMediaDays IS NOT NULL)
       AND EXISTS(SELECT 1 FROM dbo.TblBusinessMember bm JOIN dbo.TblUser u ON u.UserID=bm.UserID
         WHERE bm.BusinessID=p.BusinessID AND bm.UserID=p.IndependentIntentByUserID AND bm.Role=N'OWNER'
           AND bm.Status=N'ACTIVE' AND u.Status=N'ACTIVE')
     ORDER BY p.BusinessID OPTION(MAXDOP 1)`,
     [{name:"after",type:sql.UniqueIdentifier,value:cursor}]);
   const target=result.recordset[0]?.BusinessID;
   if(!target){cursor=null;return null;}
   if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(target))throw Error("EXPIRY_SHADOW_TARGET_INVALID");
   // Advance even on preview failure, so one expensive tenant cannot starve others.
   cursor=target;
   if(!enabled())return null;
   const report=await previewExpirationBatch(target);
   return {mode:"SHADOW_ONLY" as const, sampledRows:report.sampledRows,moreCandidates:report.moreCandidates,
    textCandidates:report.textCandidates,mediaCandidates:report.mediaCandidates,blockedRows:report.blockedRows,
    derivedRows:report.derivedRows,queuedMediaRows:report.queuedMediaRows,
    legacyAutomaticConfigured:report.legacyAutomaticConfigured,authorizedRows:0 as const,expiredRows:0 as const,
    deletedFiles:0 as const,activationAllowed:false as const};
  }finally{busy=false;}
 }
 return {tick};
}
