import { z } from "zod";
import {isMessageConfirmationV1Available,rejectOffMessageConfirmationV1} from "@/modules/otp/message-confirmation-v1-admission";
import { NextResponse } from "next/server";
import { parseBoundedRuntimeJsonBody } from "@/lib/api/runtime-auth";
import { authenticateExternalIntegration } from "@/modules/integrations/service";
import { OtpApiError } from "@/modules/otp/service";
import { RateLimitError } from "@/lib/security/rate-limit";
import { AuthError, ForbiddenError } from "@/lib/tenancy/errors";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store, max-age=0","X-Robots-Tag":"noindex","X-Content-Type-Options":"nosniff"};
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
function failure(error:unknown) {
  if(error instanceof OtpApiError)return reply({code:error.code},error.status);
  if(error instanceof RateLimitError)return NextResponse.json({code:"RATE_LIMITED",retryAfterSec:error.retryAfterSec},{status:429,headers:{...headers,"Retry-After":String(error.retryAfterSec)}});
  if(error instanceof AuthError||error instanceof ForbiddenError)return reply({code:"UNAUTHORIZED"},401);
  if(error instanceof z.ZodError)return reply({code:"INVALID_REQUEST"},400);
  // Never serialize/log a provider request, message, reference or credential.
  return reply({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"},503);
}
import { consumeMessageConfirmation } from "@/modules/otp/message-confirmation-service";
const schema=z.object({phone:z.string().trim().min(8).max(32),purpose:z.enum(["LOGIN","CUT_CLUB_SIGNUP"]),challengeId:z.string().uuid()}).strict();
export async function POST(request:Request) {
  if(!isMessageConfirmationV1Available())return rejectOffMessageConfirmationV1(request);
  try {
    const integration=await authenticateExternalIntegration(request.headers.get("authorization"),"otp");
    const body=schema.parse(await parseBoundedRuntimeJsonBody(request,4096));
    return reply(await consumeMessageConfirmation({integration,...body}));
  } catch(error){return failure(error);}
}
