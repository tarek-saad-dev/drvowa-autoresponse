import {query,sql,withTransaction} from "@/lib/db";
import {ConflictError,NotFoundError} from "@/lib/tenancy/errors";
import {writeAuditEvent} from "@/modules/audit/service";
import {evaluateStorageBudget,STORAGE_BUDGET_GIB,projectStorageWithUploads} from "./storage-budget-policy";
import {getTenantMediaStageSnapshot} from "./media-stage-reservations";
import {lockPrivacyStorage} from "./privacy-storage-lock";

const scope=(businessId:string)=>[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}];
type Row={budgetGiB:number|null;messageRows:number;textBytes:number;mediaRows:number;declaredMediaBytes:number;mediaUnknownSizeRows:number;checksumRecordedRows:number;pendingPurgeRows:number};
export async function getTenantStorageUsage(businessId:string){
 const r=await query<Row>(`
 WITH Usage AS (
 SELECT COUNT_BIG(*) messageRows,
 COALESCE(SUM(CONVERT(bigint,DATALENGTH(m.TextContent))),0) textBytes,
 COUNT_BIG(CASE WHEN m.MediaStorageKey IS NOT NULL THEN 1 END) mediaRows,
 COALESCE(SUM(CASE WHEN m.MediaStorageKey IS NOT NULL AND m.MediaSizeBytes>0 THEN CONVERT(bigint,m.MediaSizeBytes) ELSE CONVERT(bigint,0) END),0) declaredMediaBytes,
 COUNT_BIG(CASE WHEN m.MediaStorageKey IS NOT NULL AND (m.MediaSizeBytes IS NULL OR m.MediaSizeBytes<=0) THEN 1 END) mediaUnknownSizeRows,
 COUNT_BIG(CASE WHEN m.MediaStorageKey IS NOT NULL AND m.MediaSha256 IS NOT NULL AND m.MediaStoredAtUtc IS NOT NULL THEN 1 END) checksumRecordedRows
 FROM dbo.TblMessage m WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL
 AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
 )
 SELECT p.StorageBudgetGiB budgetGiB,u.*,
 (SELECT COUNT_BIG(*) FROM dbo.TblWhatsAppMediaPurge q WHERE q.BusinessID=b.BusinessID AND q.DeletedAtUtc IS NULL) pendingPurgeRows
 FROM dbo.TblBusiness b CROSS JOIN Usage u
 LEFT JOIN dbo.TblWhatsAppRetentionPreference p ON p.BusinessID=b.BusinessID
 WHERE b.BusinessID=@businessId OPTION(MAXDOP 1)`,scope(businessId));
 const row=r.recordset[0];if(!row)throw new NotFoundError("Business not found");
 const fields=["messageRows","textBytes","mediaRows","declaredMediaBytes","mediaUnknownSizeRows","checksumRecordedRows","pendingPurgeRows"] as const;
 const counts={} as Omit<Row,"budgetGiB">;
 for(const k of fields){const raw=row[k],n=Number(raw);if(raw==null||!Number.isSafeInteger(n)||n<0)throw Error("STORAGE_USAGE_UNAVAILABLE");counts[k]=n;}
 if(counts.mediaRows>counts.messageRows||counts.mediaUnknownSizeRows>counts.mediaRows||counts.checksumRecordedRows>counts.mediaRows||!Number.isSafeInteger(counts.textBytes+counts.declaredMediaBytes))throw Error("STORAGE_USAGE_INVALID");
 const budget=row.budgetGiB;
 if(budget!==null&&!STORAGE_BUDGET_GIB.some(n=>n===budget))throw Error("STORAGE_BUDGET_INVALID");
 const evaluated=budget===null?null:evaluateStorageBudget({...counts,expiredTextBytes:0,expiredDeclaredMediaBytes:0,expiredMediaUnknownSizeRows:0},budget).current;
 const knownBytes=counts.textBytes+counts.declaredMediaBytes;
 const uploadReservations=getTenantMediaStageSnapshot(businessId);
 const uploadProjection=projectStorageWithUploads({knownBytes,reservedBytes:uploadReservations.reservedBytes,mediaUnknownSizeRows:counts.mediaUnknownSizeRows,pendingPurgeRows:counts.pendingPurgeRows,budgetGiB:budget});
 return {...counts,budgetGiB:budget,knownBytes,assessment:evaluated,uploadReservations,uploadProjection,
  mode:"ADVISORY_ONLY" as const,scope:"WHATSAPP_LOGICAL_REFERENCES" as const,enforced:false as const,
  physicalUsageVerified:false as const,measurementComplete:counts.mediaUnknownSizeRows===0&&counts.pendingPurgeRows===0};
}
// Called only from the SUPER_ADMIN route; audit and budget commit together.
// No billing, entitlement, expiry or retention fields are changed.
export async function setTenantStorageBudget(businessId:string,actorUserId:string,budgetGiB:number|null,reason:string,expectedBudgetGiB?:number|null){
 if(budgetGiB!==null&&!STORAGE_BUDGET_GIB.some(n=>n===budgetGiB))throw Error("INVALID_STORAGE_BUDGET");
 const explanation=reason.trim();if(!explanation||explanation.length>500)throw Error("BUDGET_REASON_REQUIRED");
 return withTransaction(async trx=>{
  await lockPrivacyStorage(trx,businessId);
  const b=await trx.query("SELECT BusinessID FROM dbo.TblBusiness WITH(UPDLOCK,HOLDLOCK) WHERE BusinessID=@businessId",scope(businessId));
  if(!b.recordset.length)throw new NotFoundError("Business not found");
  const old=await trx.query<{StorageBudgetGiB:number|null}>("SELECT StorageBudgetGiB FROM dbo.TblWhatsAppRetentionPreference WITH(UPDLOCK,HOLDLOCK) WHERE BusinessID=@businessId",scope(businessId));
  const previous=old.recordset[0]?.StorageBudgetGiB??null;
  if(expectedBudgetGiB!==undefined&&previous!==expectedBudgetGiB)throw new ConflictError("STORAGE_BUDGET_CHANGED");
  if(previous!==budgetGiB){
   await trx.execute(`MERGE dbo.TblWhatsAppRetentionPreference WITH(HOLDLOCK) AS t
    USING(SELECT @businessId BusinessID) s ON t.BusinessID=s.BusinessID
    WHEN MATCHED THEN UPDATE SET StorageBudgetGiB=@budget
    WHEN NOT MATCHED THEN INSERT(BusinessID,StorageBudgetGiB) VALUES(@businessId,@budget);`,[...scope(businessId),{name:"budget",type:sql.Int,value:budgetGiB}]);
   await writeAuditEvent({businessId,actorUserId,action:"WHATSAPP_STORAGE_BUDGET_CHANGED",entityType:"Business",entityId:businessId,metadata:{previousBudgetGiB:previous,budgetGiB,reason:explanation,mode:"ADVISORY_ONLY"}},trx);
  }
  return {budgetGiB,mode:"ADVISORY_ONLY" as const,enforced:false as const};
 });
}
