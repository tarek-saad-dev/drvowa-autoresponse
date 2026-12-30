import { z } from "zod";
import { parseBoundedRuntimeJsonBody } from "@/lib/api/runtime-auth";
import { authenticateExternalIntegration } from "@/modules/integrations/service";
import { OtpApiError } from "./service";
import { RateLimitError } from "@/lib/security/rate-limit";
import { AuthError, ForbiddenError } from "@/lib/tenancy/errors";
import { createIsolatedV2Draft,type V2Pair } from "./message-confirmation-v2";

const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
const response=(data:unknown,status=200)=>Response.json(data,{status,headers});
const startSchema=z.object({tenantId:z.string().uuid(),requestId:z.string().uuid(),
  phone:z.string().trim().min(8).max(32),purpose:z.enum(["LOGIN","CUT_CLUB_SIGNUP"])}).strict();
const consumeSchema=startSchema.extend({challengeId:z.string().uuid()}).strict();
function failure(error:unknown) {
  if(error instanceof OtpApiError)return response({code:error.code},error.status);
  if(error instanceof AuthError||error instanceof ForbiddenError)return response({code:"UNAUTHORIZED"},401);
  if(error instanceof z.ZodError)return response({code:"INVALID_REQUEST"},400);
  if(error instanceof RateLimitError)return Response.json({code:"RATE_LIMITED",retryAfterSec:error.retryAfterSec},{status:429,
    headers:{...headers,"Retry-After":String(error.retryAfterSec)}});
  // Do not serialize or log request contents, credentials, message, references, or scope.
  return response({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},503);
}
/** In-process HTTP acceptance adapter only; no Next route is registered.
 * Uses existing bearer-authenticated OTP integration lookup and strict schemas.
 * createIsolatedV2Draft enforces synthetic SQL-only execution and hard OFF remains unchanged.
 */
export function createIsolatedV2HttpDraft(pair:V2Pair){
  const draft=createIsolatedV2Draft(pair);
  async function start(request:Request){
    try{
      const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
      const body=startSchema.parse(await parseBoundedRuntimeJsonBody(request,4096));
      return response(await draft.start({integration,...body}));
    }catch(error){return failure(error);}
  }
  async function consume(request:Request){
    try{
      const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
      const body=consumeSchema.parse(await parseBoundedRuntimeJsonBody(request,4096));
      return response(await draft.consume({integration,...body}));
    }catch(error){return failure(error);}
  }
  return {start,consume};
}
