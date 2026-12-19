import {z} from "zod";
import {sql,withTransaction} from "@/lib/db";
import {ConflictError,ForbiddenError} from "@/lib/tenancy/errors";
import {lockPrivacyStorage} from "./privacy-storage-lock";
import {selectPlan,viewIndependentPlan,type PlanRow} from "./independent-retention-plan";

const version=z.string().uuid();
export const retentionIntentSchema=z.discriminatedUnion("action",[
 z.object({action:z.literal("RECORD_INTENT"),policyVersion:version,acknowledgement:z.literal("FUTURE_EXPIRATION_NOT_ACTIVE")}).strict(),
 z.object({action:z.literal("REVOKE_INTENT"),policyVersion:version}).strict()
]);
export type RetentionIntent=z.infer<typeof retentionIntentSchema>;
// The owner can record intent for review, but no worker is allowed to use it
// as permission to delete. Revalidate live role and policy in one transaction.
export async function changeRetentionIntent(businessId:string,userId:string,input:RetentionIntent){
 const action=retentionIntentSchema.parse(input);
 const scope=[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}];
 const actor={name:"userId",type:sql.UniqueIdentifier,value:userId};
 const expected={name:"version",type:sql.UniqueIdentifier,value:action.policyVersion};
 return withTransaction(async trx=>{
  await lockPrivacyStorage(trx,businessId);
  const membership=await trx.query<{Allowed:number}>(`SELECT CAST(1 AS int) Allowed
    FROM dbo.TblBusinessMember bm WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblUser u WITH(HOLDLOCK) ON u.UserID=bm.UserID
    WHERE bm.BusinessID=@businessId AND bm.UserID=@userId AND bm.Role=N'OWNER' AND bm.Status=N'ACTIVE' AND u.Status=N'ACTIVE'`,[...scope,actor]);
  if(membership.recordset.length!==1)throw new ForbiddenError("Owner membership required");
  const result=await trx.query<PlanRow>(selectPlan,scope);
  const row=result.recordset[0];
  if(!row?.IndependentPolicyVersion||row.IndependentPolicyVersion.toLowerCase()!==action.policyVersion.toLowerCase())throw new ConflictError("RETENTION_POLICY_CHANGED");
  if(action.action==="RECORD_INTENT"){
   if((row.PlannedTextDays===null&&row.PlannedMediaDays===null)||row.AutomaticEnabledAtUtc)throw new ConflictError("RETENTION_INTENT_UNAVAILABLE");
   // First confirmation is preserved. A different owner must revoke and
   // refresh the version before recording a new confirmation.
   if(row.IndependentIntentAtUtc)throw new ConflictError("RETENTION_INTENT_ALREADY_RECORDED");
   const changed=await trx.execute(`UPDATE dbo.TblWhatsAppRetentionPreference
    SET IndependentIntentAtUtc=SYSUTCDATETIME(),IndependentIntentByUserID=@userId
    WHERE BusinessID=@businessId AND IndependentPolicyVersion=@version AND IndependentIntentAtUtc IS NULL
    AND AutomaticEnabledAtUtc IS NULL AND (PlannedTextDays IS NOT NULL OR PlannedMediaDays IS NOT NULL)`,[...scope,actor,expected]);
   if(changed!==1)throw new ConflictError("RETENTION_POLICY_CHANGED");
  }else{
   // Rotate even if no intent exists: delayed record requests cannot replay.
   const changed=await trx.execute(`UPDATE dbo.TblWhatsAppRetentionPreference
     SET IndependentIntentAtUtc=NULL,IndependentIntentByUserID=NULL,IndependentPolicyVersion=NEWID()
     WHERE BusinessID=@businessId AND IndependentPolicyVersion=@version`,[...scope,expected]);
   if(changed!==1)throw new ConflictError("RETENTION_POLICY_CHANGED");
  }
  const next=await trx.query<PlanRow>(selectPlan,scope);
  if(!next.recordset[0])throw Error("RETENTION_INTENT_UNAVAILABLE");
  return viewIndependentPlan(next.recordset[0]);
 });
}
