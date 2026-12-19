import {requireRuntimeBearer,parseBoundedRuntimeJsonBody} from "@/lib/api/runtime-auth";
import {handleApiError,jsonOk} from "@/lib/api/http";
import {outboundReceiptSchema,recordOutboundReceipts} from "@/modules/messaging/outbound-receipts";
export async function POST(request:Request){
 try{
  requireRuntimeBearer(request.headers.get("authorization"));
  const batch=outboundReceiptSchema.parse(await parseBoundedRuntimeJsonBody(request));
  return jsonOk(await recordOutboundReceipts(batch));
 }catch(error){return handleApiError(error);}
}
