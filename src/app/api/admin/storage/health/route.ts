import {z} from "zod";
import {requirePlatformAdmin} from "@/modules/platform-admin/service";
import {handleApiError,jsonOk} from "@/lib/api/http";
import {assertRateLimit} from "@/lib/security/rate-limit";
import {inspectInfrastructureStorage,inspectInfrastructureMedia,inspectInfrastructureIntegrity} from "@/modules/platform-admin/infrastructure-storage-health";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 try{
  await requirePlatformAdmin({roles:["SUPER_ADMIN"]});
  const kind=z.enum(["metadata","media","integrity"]).parse(new URL(request.url).searchParams.get("kind")??"metadata");
  // Shared across admins in this process, rather than multiplying scan budget by users.
  assertRateLimit("infrastructure-storage:"+kind,{limit:1,windowMs:60_000});
  const r=jsonOk(kind==="metadata"?await inspectInfrastructureStorage():kind==="media"?await inspectInfrastructureMedia():await inspectInfrastructureIntegrity());
  r.headers.set("Cache-Control","private, no-store");return r;
 }catch(error){return handleApiError(error);}
}
