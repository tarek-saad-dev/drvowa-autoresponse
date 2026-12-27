import {z} from "zod";
import {handleApiError,jsonOk,parseJsonBody} from "@/lib/api/http";
import {requirePlatformAdmin} from "@/modules/platform-admin/service";
import {assertRateLimit,RATE_LIMITS} from "@/lib/security/rate-limit";
import {STORAGE_BUDGET_GIB} from "@/modules/messaging/storage-budget-policy";
import {getTenantStorageUsage,setTenantStorageBudget} from "@/modules/messaging/tenant-storage-usage";
const budget=z.number().int().refine(n=>STORAGE_BUDGET_GIB.some(x=>x===n)).nullable();
const schema=z.object({budgetGiB:budget,expectedBudgetGiB:budget,reason:z.string().trim().min(1).max(500)}).strict();
type Context={params:Promise<{businessId:string}>};
export async function GET(_request:Request,context:Context){
 try{
  const admin=await requirePlatformAdmin({roles:["SUPER_ADMIN"]});
  const id=z.string().uuid().parse((await context.params).businessId);
  assertRateLimit("storage-admin:"+admin.userId,RATE_LIMITS.retentionPreview);
  const r=jsonOk(await getTenantStorageUsage(id));r.headers.set("Cache-Control","private, no-store");return r;
 }catch(e){return handleApiError(e);}
}
export async function PUT(request:Request,context:Context){
 try{
  const admin=await requirePlatformAdmin({roles:["SUPER_ADMIN"]});
  const id=z.string().uuid().parse((await context.params).businessId);
  assertRateLimit("storage-admin:"+admin.userId,RATE_LIMITS.retentionPreview);
  const input=schema.parse(await parseJsonBody(request));
  const r=jsonOk(await setTenantStorageBudget(id,admin.userId,input.budgetGiB,input.reason,input.expectedBudgetGiB));r.headers.set("Cache-Control","private, no-store");return r;
 }catch(e){return handleApiError(e);}
}
