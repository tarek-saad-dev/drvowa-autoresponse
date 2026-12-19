import {requireApiBusiness} from "@/lib/api/auth-context";
import {requireBusinessRole} from "@/lib/tenancy/require-role";
import {handleApiError,jsonOk} from "@/lib/api/http";
import {assertRateLimit,RATE_LIMITS} from "@/lib/security/rate-limit";
import {getTenantStorageUsage} from "@/modules/messaging/tenant-storage-usage";
export async function GET(){
 try{
  const {user,businessId}=await requireApiBusiness();
  await requireBusinessRole(user.userId,businessId,["OWNER"]);
  assertRateLimit("retention-preview:"+businessId,RATE_LIMITS.retentionPreview);
  const r=jsonOk(await getTenantStorageUsage(businessId));r.headers.set("Cache-Control","private, no-store");return r;
 }catch(e){return handleApiError(e);}
}
