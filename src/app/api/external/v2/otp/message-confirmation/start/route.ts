import { rejectOffMessageConfirmationV2 } from "@/modules/otp/message-confirmation-v2-admission";
export const runtime="nodejs";
export const dynamic="force-dynamic";
// Shell only: future production assembly requires independent security review,
// registered schema, signed receiver mapping, and paired acceptance. Do not
// import test-only factories or trust request body scope here.
export async function POST(request:Request){
  return rejectOffMessageConfirmationV2(request);
}
