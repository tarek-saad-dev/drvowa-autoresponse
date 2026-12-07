import {requireApiBusiness} from "@/lib/api/auth-context";
import {requireBusinessRole} from "@/lib/tenancy/require-role";
import {handleApiError,jsonOk,parseJsonBody} from "@/lib/api/http";
import {assertRateLimit,RATE_LIMITS} from "@/lib/security/rate-limit";
import {getIndependentRetentionPlan,saveIndependentRetentionPlan,previewSavedPlanPreflight,independentRetentionPlanSchema} from "@/modules/messaging/independent-retention-plan";
import {previewExpirationBatch} from "@/modules/messaging/expiration-batch-preview";
async function owner(){const {user,businessId}=await requireApiBusiness();await requireBusinessRole(user.userId,businessId,["OWNER"]);return businessId;}
function response(data:unknown){const r=jsonOk(data);r.headers.set("Cache-Control","private, no-store");return r;}
export async function GET(request:Request){try{
 const businessId=await owner();
 const params=new URL(request.url).searchParams;
 if(params.get("batch")==="1"){
  assertRateLimit("retention-preview:"+businessId,RATE_LIMITS.retentionPreview);
  return response(await previewExpirationBatch(businessId));
 }
 if(params.get("preflight")==="1"){
  assertRateLimit("retention-preview:"+businessId,RATE_LIMITS.retentionPreview);
  return response(await previewSavedPlanPreflight(businessId));
 }
 return response(await getIndependentRetentionPlan(businessId));
}catch(e){return handleApiError(e);}}
export async function PUT(request:Request){try{
 const businessId=await owner();
 assertRateLimit("retention-plan:"+businessId,RATE_LIMITS.retentionPreview);
 return response(await saveIndependentRetentionPlan(businessId,independentRetentionPlanSchema.parse(await parseJsonBody(request))));
}catch(e){return handleApiError(e);}}
