import { z } from "zod";
import {query,sql,withTransaction} from "@/lib/db";
import {lockPrivacyStorage} from "./privacy-storage-lock";
import {RETENTION_PREVIEW_DAYS} from "./privacy-center-service";

const day=z.number().int().refine(n=>RETENTION_PREVIEW_DAYS.some(d=>d===n)).nullable();
// Strict: no automatic, apply, consent, tenant ID or other action accepted.
export const independentRetentionPlanSchema=z.object({textDays:day,mediaDays:day}).strict();
export type IndependentRetentionPlan=z.infer<typeof independentRetentionPlanSchema>;
export type PlanRow={IndependentPolicyVersion:string|null;IndependentIntentAtUtc:Date|null;IndependentIntentOwnerActive:boolean;PlannedTextDays:number|null;PlannedMediaDays:number|null;IndependentPlanUpdatedAtUtc:Date|null;RetentionDays:number|null;AutomaticEnabledAtUtc:Date|null};
const scope=(businessId:string)=>[{name:"businessId",type:sql.UniqueIdentifier,value:businessId}];
export const selectPlan="SELECT p.PlannedTextDays,p.PlannedMediaDays,p.IndependentPlanUpdatedAtUtc,p.RetentionDays,p.AutomaticEnabledAtUtc,p.IndependentPolicyVersion,p.IndependentIntentAtUtc,CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.TblBusinessMember bm JOIN dbo.TblUser u ON u.UserID=bm.UserID WHERE bm.BusinessID=p.BusinessID AND bm.UserID=p.IndependentIntentByUserID AND bm.Role=N'OWNER' AND bm.Status=N'ACTIVE' AND u.Status=N'ACTIVE') THEN 1 ELSE 0 END AS bit) IndependentIntentOwnerActive FROM dbo.TblWhatsAppRetentionPreference p WHERE p.BusinessID=@businessId";
export function viewIndependentPlan(row:PlanRow|undefined){
 return {textDays:row?.PlannedTextDays??null,mediaDays:row?.PlannedMediaDays??null,
  savedAtUtc:row?.IndependentPlanUpdatedAtUtc?.toISOString()??null,
  policyVersion:row?.IndependentPolicyVersion??null,
  intentRecordedAtUtc:row?.IndependentIntentAtUtc?.toISOString()??null,
  intentState:row?.IndependentIntentAtUtc?(row.IndependentIntentOwnerActive&&!row.AutomaticEnabledAtUtc?"RECORDED_NOT_ACTIVE":"RECONFIRM_REQUIRED"):"NOT_RECORDED",
  mode:"PLAN_ONLY" as const,automatic:false as const,activationAllowed:false as const,
  legacyAutomaticConfigured:Boolean(row?.RetentionDays&&row?.AutomaticEnabledAtUtc)};
}
export async function getIndependentRetentionPlan(businessId:string){
 const r=await query<PlanRow>(selectPlan,scope(businessId));return viewIndependentPlan(r.recordset[0]);
}
export async function saveIndependentRetentionPlan(businessId:string,input:IndependentRetentionPlan){
 const {textDays,mediaDays}=independentRetentionPlanSchema.parse(input);
 return withTransaction(async trx=>{
  await lockPrivacyStorage(trx,businessId);
  // Existing settings and consent are untouched. The legacy worker does not
  // read these new plan columns. Never enable any policy by saving a plan.
  await trx.execute(`MERGE dbo.TblWhatsAppRetentionPreference WITH(HOLDLOCK) AS t
   USING(SELECT @businessId BusinessID) s ON t.BusinessID=s.BusinessID
   WHEN MATCHED THEN UPDATE SET PlannedTextDays=@textDays,PlannedMediaDays=@mediaDays,IndependentPlanUpdatedAtUtc=SYSUTCDATETIME(),IndependentPolicyVersion=NEWID(),IndependentIntentAtUtc=NULL,IndependentIntentByUserID=NULL
   WHEN NOT MATCHED THEN INSERT(BusinessID,PlannedTextDays,PlannedMediaDays,IndependentPlanUpdatedAtUtc,IndependentPolicyVersion)
   VALUES(@businessId,@textDays,@mediaDays,SYSUTCDATETIME(),NEWID());`,[
   ...scope(businessId),{name:"textDays",type:sql.Int,value:textDays},{name:"mediaDays",type:sql.Int,value:mediaDays}]);
  const r=await trx.query<PlanRow>(selectPlan,scope(businessId));
  if(!r.recordset[0])throw Error("RETENTION_PLAN_NOT_SAVED");
  return viewIndependentPlan(r.recordset[0]);
 });
}
type PreflightRow={textCandidates:number;mediaCandidates:number;textBlockedByAi:number;mediaBlockedByAi:number;historicalFallbackRows:number};
export async function previewSavedPlanPreflight(businessId:string){
 const plan=await getIndependentRetentionPlan(businessId);
 // No active scan if no duration is saved. All findings are advisory only.
 if(plan.textDays===null&&plan.mediaDays===null)return {plan,preflight:null};
 const r=await query<PreflightRow>(`
 WITH Candidates AS (
  SELECT m.ConversationID,
   CASE WHEN @textDays IS NOT NULL AND DATALENGTH(m.TextContent)>0 AND age.AgeAt<DATEADD(day,-@textDays,SYSUTCDATETIME()) THEN 1 ELSE 0 END AS ExpiredText,
   CASE WHEN @mediaDays IS NOT NULL AND m.MediaStorageKey IS NOT NULL AND age.AgeAt<DATEADD(day,-@mediaDays,SYSUTCDATETIME()) THEN 1 ELSE 0 END AS ExpiredMedia,
   CASE WHEN m.IsHistorical=1 AND (m.ProviderTimestampUtc IS NULL OR m.ProviderTimestampUtc>m.CreatedAtUtc) THEN 1 ELSE 0 END AS FallbackAge,
   CASE WHEN EXISTS(SELECT 1 FROM dbo.TblAiReplyJob j WHERE j.BusinessID=m.BusinessID AND j.ConversationID=m.ConversationID AND j.Status NOT IN(N'SENT',N'SKIPPED',N'FAILED',N'COALESCED')) THEN 1 ELSE 0 END AS ActiveAi
  FROM dbo.TblMessage m
  CROSS APPLY (SELECT CASE WHEN m.IsHistorical=1 AND m.ProviderTimestampUtc IS NOT NULL AND m.ProviderTimestampUtc<=m.CreatedAtUtc THEN m.ProviderTimestampUtc ELSE m.CreatedAtUtc END AS AgeAt) age
  WHERE m.BusinessID=@businessId AND m.PrivacyPurgedAtUtc IS NULL
   AND EXISTS(SELECT 1 FROM dbo.TblChannelConnection ch WHERE ch.BusinessID=m.BusinessID AND ch.ChannelConnectionID=m.ChannelConnectionID AND ch.Channel=N'WHATSAPP')
 )
 SELECT COUNT_BIG(CASE WHEN ExpiredText=1 THEN 1 END) AS textCandidates,
 COUNT_BIG(CASE WHEN ExpiredMedia=1 THEN 1 END) AS mediaCandidates,
 COUNT_BIG(CASE WHEN ExpiredText=1 AND ActiveAi=1 THEN 1 END) AS textBlockedByAi,
 COUNT_BIG(CASE WHEN ExpiredMedia=1 AND ActiveAi=1 THEN 1 END) AS mediaBlockedByAi,
 COUNT_BIG(CASE WHEN (ExpiredText=1 OR ExpiredMedia=1) AND FallbackAge=1 THEN 1 END) AS historicalFallbackRows
 FROM Candidates`,[
 ...scope(businessId),{name:"textDays",type:sql.Int,value:plan.textDays},{name:"mediaDays",type:sql.Int,value:plan.mediaDays}]);
 const row=r.recordset[0];
 const keys=["textCandidates","mediaCandidates","textBlockedByAi","mediaBlockedByAi","historicalFallbackRows"] as const;
 const counts={} as PreflightRow;
 for(const key of keys){const raw=row?.[key],n=Number(raw);if(raw==null||!Number.isSafeInteger(n)||n<0)throw Error("RETENTION_PREFLIGHT_UNAVAILABLE");counts[key]=n;}
 if(counts.textBlockedByAi>counts.textCandidates||counts.mediaBlockedByAi>counts.mediaCandidates)throw Error("RETENTION_PREFLIGHT_INVALID");
 return {plan,preflight:{...counts,mode:"ADVISORY_ONLY" as const,activationAllowed:false as const,
  // A candidate not blocked by known AI work is NOT safe to purge: still
  // need unresolved sends, derived data, backup, reimport and writer audit.
  unresolvedGates:["BACKUP_RESTORE","OUTBOUND_AND_DERIVED_DEPENDENCIES","EXPIRY_FENCES","OWNER_DELETION_CONSENT"] as const}};
}
