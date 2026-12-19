import {requireApiBusiness} from "@/lib/api/auth-context";
import {requireBusinessRole} from "@/lib/tenancy/require-role";
import {handleApiError,jsonOk,parseJsonBody} from "@/lib/api/http";
import {assertRateLimit,RATE_LIMITS} from "@/lib/security/rate-limit";
import {changeRetentionIntent,retentionIntentSchema} from "@/modules/messaging/independent-retention-intent";
export async function PUT(request:Request){
 try{
  const {user,businessId}=await requireApiBusiness();
  await requireBusinessRole(user.userId,businessId,["OWNER"]);
  assertRateLimit("retention-plan:"+businessId,RATE_LIMITS.retentionPreview);
  const data=await changeRetentionIntent(businessId,user.userId,retentionIntentSchema.parse(await parseJsonBody(request)));
  const response=jsonOk(data);response.headers.set("Cache-Control","private, no-store");return response;
 }catch(error){return handleApiError(error);}
}
