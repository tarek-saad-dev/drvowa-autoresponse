import { z } from "zod";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import { handleApiError,jsonError,jsonOk,parseJsonBody } from "@/lib/api/http";
import { assertRateLimit,RATE_LIMITS } from "@/lib/security/rate-limit";
import {previewIndependentRetention} from "@/modules/messaging/privacy-center-service";
import {getRetentionSettings,saveRetentionPreference,automaticRetentionAvailable,RETENTION_DAYS} from "@/modules/messaging/privacy-purge-service";
async function owner(){const {user,businessId}=await requireApiBusiness();await requireBusinessRole(user.userId,businessId,["OWNER"]);return businessId;}
function response(data:Awaited<ReturnType<typeof getRetentionSettings>>){const r=jsonOk(data);r.headers.set("Cache-Control","private, no-store");return r;}
export async function GET(request:Request){try{
 const businessId=await owner();
 const p=new URL(request.url).searchParams;
 if(p.has("previewTextDays")||p.has("previewMediaDays")){
  const day=z.coerce.number().int().refine(n=>RETENTION_DAYS.some(d=>d===n));
  const textDays=day.parse(p.get("previewTextDays")),mediaDays=day.parse(p.get("previewMediaDays"));
  assertRateLimit("retention-preview:"+businessId,RATE_LIMITS.retentionPreview);
  const r=jsonOk(await previewIndependentRetention(businessId,textDays,mediaDays));
  r.headers.set("Cache-Control","private, no-store");return r;
 }
 return response(await getRetentionSettings(businessId));
}catch(e){return handleApiError(e);}}
export async function POST(request:Request){try{
 const businessId=await owner();
 const {days,automatic,confirmation}=z.object({days:z.number().int().refine(n=>RETENTION_DAYS.some(d=>d===n)).nullable(),automatic:z.boolean().default(false),confirmation:z.literal("DELETE_EXPIRED_CONTENT").optional()}).strict().parse(await parseJsonBody(request));
 if(automatic&&(days===null||confirmation!=="DELETE_EXPIRED_CONTENT"))return jsonError("Explicit retention deletion confirmation required",400);
 if(automatic&&!automaticRetentionAvailable())return jsonError("Automatic retention unavailable",409);
 await saveRetentionPreference(businessId,days,automatic);
 return response(await getRetentionSettings(businessId));
}catch(e){return handleApiError(e);}}
