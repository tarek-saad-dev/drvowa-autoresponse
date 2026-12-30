import {isMessageConfirmationV2Available,rejectOffMessageConfirmationV2} from "@/modules/otp/message-confirmation-v2-admission";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(request:Request){
  if(!isMessageConfirmationV2Available())return rejectOffMessageConfirmationV2(request);
  const {productionV2Capability}=await import("@/modules/otp/message-confirmation-v2-production-http");
  return productionV2Capability(request);
}
