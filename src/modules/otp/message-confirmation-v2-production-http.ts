import {z} from "zod";
import {parseBoundedRuntimeJsonBody} from "@/lib/api/runtime-auth";
import {authenticateExternalIntegration} from "@/modules/integrations/service";
import {OtpApiError} from "./service";
import {RateLimitError} from "@/lib/security/rate-limit";
import {AuthError,ForbiddenError} from "@/lib/tenancy/errors";
import {isMessageConfirmationV2Available,rejectOffMessageConfirmationV2} from "./message-confirmation-v2-admission";
import {capabilityProductionMessageConfirmationV2,startProductionMessageConfirmationV2,consumeProductionMessageConfirmationV2} from "./message-confirmation-v2";

const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
const response=(data:unknown,status=200)=>Response.json(data,{status,headers});
const capabilitySchema=z.object({tenantId:z.string().uuid()}).strict();
const startSchema=capabilitySchema.extend({requestId:z.string().uuid(),phone:z.string().trim().min(8).max(32),
 purpose:z.enum(["LOGIN","CUT_CLUB_SIGNUP"])}).strict();
const consumeSchema=startSchema.extend({challengeId:z.string().uuid()}).strict();
function failure(error:unknown) {
 if(error instanceof OtpApiError)return response({code:error.code},error.status);
 if(error instanceof AuthError||error instanceof ForbiddenError)return response({code:"UNAUTHORIZED"},401);
 if(error instanceof z.ZodError)return response({code:"INVALID_REQUEST"},400);
 if(error instanceof RateLimitError)return Response.json({code:"RATE_LIMITED",retryAfterSec:error.retryAfterSec},{status:429,
  headers:{...headers,"Retry-After":String(error.retryAfterSec)}});
 // No request, reference, proof, credentials or mapping fields in logs.
 return response({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},503);
}
export async function productionV2Capability(request:Request){
 if(!isMessageConfirmationV2Available())return rejectOffMessageConfirmationV2(request);
 try{
  const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
  const body=capabilitySchema.parse(await parseBoundedRuntimeJsonBody(request,4096));
  return response(await capabilityProductionMessageConfirmationV2(integration,body.tenantId));
 }catch(error){return failure(error);}
}
export async function productionV2Start(request:Request){
 if(!isMessageConfirmationV2Available())return rejectOffMessageConfirmationV2(request);
 try{
  const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
  const body=startSchema.parse(await parseBoundedRuntimeJsonBody(request,4096));
  return response(await startProductionMessageConfirmationV2({integration,...body}));
 }catch(error){return failure(error);}
}
export async function productionV2Consume(request:Request){
 if(!isMessageConfirmationV2Available())return rejectOffMessageConfirmationV2(request);
 try{
  const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
  const body=consumeSchema.parse(await parseBoundedRuntimeJsonBody(request,4096));
  return response(await consumeProductionMessageConfirmationV2({integration,...body}));
 }catch(error){return failure(error);}
}
