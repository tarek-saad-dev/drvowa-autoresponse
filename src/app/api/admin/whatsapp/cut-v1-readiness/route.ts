import {requirePlatformAdmin} from "@/modules/platform-admin/service";
import {readCutV1Readiness} from "@/modules/otp/message-confirmation-v1-readiness";
import {AuthError,ForbiddenError} from "@/lib/tenancy/errors";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
const response=(body:unknown,status=200)=>Response.json(body,{status,headers});
/** Same authenticated operational admin boundary as WhatsApp alerts, narrowed
 * to existing SUPER_ADMIN only. Not a public/runtime/finance-token endpoint. */
export async function GET(request:Request){
 try{
  await requirePlatformAdmin({roles:["SUPER_ADMIN"]});
  if(new URL(request.url).search!=="")return response({code:"INVALID_REQUEST"},400);
  return response(await readCutV1Readiness());
 }catch(error){
  if(error instanceof AuthError)return response({code:"UNAUTHORIZED"},401);
  if(error instanceof ForbiddenError)return response({code:"FORBIDDEN"},403);
  // Never serialize or log raw SQL/config/error details.
  return response({code:"READINESS_UNAVAILABLE"},503);
 }
}
