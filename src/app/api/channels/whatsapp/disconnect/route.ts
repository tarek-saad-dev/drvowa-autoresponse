import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, jsonError, parseJsonBody } from "@/lib/api/http";
import { z } from "zod";
import { WhatsAppRuntimeError } from "@/modules/channels/runtime-client";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import { stopWhatsAppRuntime } from "@/modules/channels/whatsapp-service";

const disconnectSchema=z.object({unlink:z.boolean()}).strict();
export async function POST(request:Request) {
  try {
    const { businessId } = await requireApiBusiness();
    const intent=request.body?disconnectSchema.parse(await parseJsonBody(request)):{unlink:false};
    const view = await stopWhatsAppRuntime({ businessId,unlink:intent.unlink });
    return jsonOk({
      uiState: view.uiState,
      message: view.message ?? null,
      runtime: view.runtime,
      connection: view.connection
        ? {
            channelConnectionId: view.connection.channelConnectionId,
            status: view.connection.status,
            isActive: view.connection.isActive,
            displayName: view.connection.displayName,
            maskedPhone: view.connection.maskedPhone,
          }
        : null,
    });
  } catch (error) {
    if(error instanceof WhatsAppRuntimeError) return jsonError(mapUserFacingError({code:error.code},"تعذر تأكيد فك الربط. تحقق من حالة الاتصال."),error.status>=400&&error.status<600?error.status:503,{code:error.code});
    return handleApiError(error);
  }
}
