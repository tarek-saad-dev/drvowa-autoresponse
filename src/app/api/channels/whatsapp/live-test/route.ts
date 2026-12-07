import { z } from "zod";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { requireBusinessRole } from "@/lib/tenancy";
import { assertBrandAdminSameOrigin } from "@/lib/security/brand-origin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { handleApiError,jsonOk,parseJsonBody } from "@/lib/api/http";
import { isLiveTestPilotAvailable,startControlledLiveTest,advanceControlledLiveTest } from "@/modules/channels/live-test-lifecycle";

export const dynamic="force-dynamic";
const input=z.discriminatedUnion("action",[
 z.object({action:z.literal("start")}).strict(),
 z.object({action:z.literal("advance"),attemptId:z.string().uuid()}).strict()
]);
function response(data:unknown){
 const res=jsonOk(data);
 res.headers.set("Cache-Control","private, no-store");
 return res;
}
export async function GET(){
 try{
  const {businessId,user}=await requireApiBusiness();
  await requireBusinessRole(user.userId,businessId,["OWNER"]);
  return response({available:await isLiveTestPilotAvailable(businessId)});
 }catch(error){return handleApiError(error);}
}
export async function POST(request:Request){
 try{
  const {businessId,user}=await requireApiBusiness();
  await requireBusinessRole(user.userId,businessId,["OWNER"]);
  assertBrandAdminSameOrigin(request);
  const data=input.parse(await parseJsonBody(request));
  assertRateLimit("wa-live-test:"+businessId+":"+data.action,data.action==="start"?{limit:5,windowMs:60_000}:{limit:35,windowMs:60_000});
  return response(data.action==="start"?await startControlledLiveTest(businessId):await advanceControlledLiveTest(businessId,data.attemptId));
 }catch(error){return handleApiError(error);}
}
