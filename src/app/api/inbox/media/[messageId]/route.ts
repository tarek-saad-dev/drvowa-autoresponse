import { MediaStorageError, validMediaKey } from "@/modules/messaging/media-storage";
import { openMediaByBackend } from "@/modules/messaging/media-backend";
import { query, sql } from "@/lib/db";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonError } from "@/lib/api/http";

export async function GET(request: Request, context: { params: Promise<{ messageId: string }> }) {
  try {
    const { businessId } = await requireApiBusiness();
    const { messageId } = await context.params;
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) return jsonError("Invalid message ID", 400);
    const result = await query<{ MediaStorageKey: string | null; MediaMimeType: string | null; MediaFileName: string | null; MediaStorageBackend:string|null; MediaSizeBytes:number|null }>(
      "SELECT MediaStorageKey, MediaMimeType, MediaFileName, MediaStorageBackend, MediaSizeBytes FROM dbo.TblMessage WHERE BusinessID=@businessId AND MessageID=@messageId AND MediaExpiredAtUtc IS NULL AND PrivacyPurgedAtUtc IS NULL AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=TblMessage.BusinessID AND cm.MessageID=TblMessage.MessageID) AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblMessage.BusinessID AND pv.ConversationID=TblMessage.ConversationID)",
      [
        { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
        { name: "messageId", type: sql.UniqueIdentifier, value: messageId },
      ],
    );
    const media = result.recordset[0];
    if (!media?.MediaStorageKey || !validMediaKey(media.MediaStorageKey)) return jsonError("Media unavailable", 404);
    // No validators are emitted yet; If-Range requests safely fall back to 200.
    const stored=await openMediaByBackend({key:media.MediaStorageKey,backend:media.MediaStorageBackend,size:media.MediaSizeBytes,rangeHeader:request.headers.has("if-range")?null:request.headers.get("range"),signal:request.signal});
    if(stored.kind==="invalid-range")return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+stored.size,"Cache-Control":"private, no-store","Accept-Ranges":"bytes"}});
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/webm", "video/mp4", "video/webm", "application/pdf"];
    const mime = allowed.includes(media.MediaMimeType || "") ? media.MediaMimeType! : "application/octet-stream";
    const name = (media.MediaFileName || "attachment").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 90);
    return new Response(stored.body, { status:stored.range?206:200,headers: {
      "Content-Type": mime,
      "Content-Length": String(stored.length),
      "Accept-Ranges": "bytes",
      ...(stored.range?{"Content-Range":`bytes ${stored.range.start}-${stored.range.end}/${stored.size}`}:{}),
      "Content-Disposition": (mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/") ? "inline" : "attachment") + "; filename=" + name,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    if(error instanceof MediaStorageError)return jsonError("Media unavailable",error.status,{code:error.code});
    return handleApiError(error);
  }
}
