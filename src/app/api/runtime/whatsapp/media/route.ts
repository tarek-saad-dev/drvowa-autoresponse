import { MAX_MEDIA_BYTES, MediaStorageError, mediaKey, stageMedia } from "@/modules/messaging/media-storage";
import { lockPrivacyStorage } from "@/modules/messaging/privacy-storage-lock";
import { query, sql, withTransaction } from "@/lib/db";
import { requireRuntimeBearer } from "@/lib/api/runtime-auth";
import { handleApiError, jsonError, jsonOk } from "@/lib/api/http";
import { blocksPrivateContact } from "@/modules/messaging/private-contact-service";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";

const ALLOWED = ["image/jpeg", "image/png", "image/webp", "image/gif",
  "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "video/mp4", "video/webm",
  "application/pdf", "application/octet-stream"];

export async function POST(request: Request) {
  try {
    requireRuntimeBearer(request.headers.get("authorization"));
    const accountKey = request.headers.get("x-drvo-account-key") || "";
    const providerId = request.headers.get("x-drvo-provider-message-id") || "";
    const mime = (request.headers.get("x-drvo-media-mime") || "").toLowerCase();
    const fileName = (request.headers.get("x-drvo-media-name") || "").slice(0, 256);
    const length = Number(request.headers.get("content-length"));
    if (!accountKey || accountKey.length>64 || !providerId || providerId.length>256 || !ALLOWED.includes(mime))
      return jsonError("Invalid media metadata", 400);
    if (!Number.isSafeInteger(length) || length<1 || length>MAX_MEDIA_BYTES)
      return jsonError("Invalid media size", 413);
    const channel = await resolveChannelByExternalAccountKey(accountKey);
    if (!channel) return jsonError("Unknown account", 404);
    const params = [
      { name: "businessId", type: sql.UniqueIdentifier, value: channel.businessId },
      { name: "channelId", type: sql.UniqueIdentifier, value: channel.channelConnectionId },
      { name: "providerId", type: sql.NVarChar(256), value: providerId },
    ];
    const existing = await query<{ MessageID: string; MediaStorageKey: string | null; PhoneNormalized: string | null; IsHistorical: boolean; PrivacyPurgedAtUtc: Date | null; MediaExpiredAtUtc: Date | null; IsCurrent: boolean }>(
      `SELECT TOP 1 m.MessageID, m.MediaStorageKey, c.PhoneNormalized, m.IsHistorical, m.PrivacyPurgedAtUtc, m.MediaExpiredAtUtc, CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID) THEN 1 ELSE 0 END AS bit) IsCurrent FROM dbo.TblMessage m
       LEFT JOIN dbo.TblContact c ON c.ContactID=m.ContactID AND c.BusinessID=m.BusinessID
       WHERE m.BusinessID=@businessId AND m.ChannelConnectionID=@channelId AND m.ProviderMessageID=@providerId`,
      params,
    );
    if (!existing.recordset.length) return jsonError("Message not synced yet", 409);
    if (existing.recordset[0].IsCurrent === false || existing.recordset[0].PrivacyPurgedAtUtc || existing.recordset[0].MediaExpiredAtUtc || await blocksPrivateContact(channel.businessId, existing.recordset[0].PhoneNormalized) ||
        (channel.whatsappHistoryImportEnabled === false && existing.recordset[0].IsHistorical)) {
      return jsonOk({ stored: false, ignored: true });
    }
    if (existing.recordset[0].MediaStorageKey) return jsonOk({ stored: true, duplicate: true });
    if (!request.body) return jsonError("Empty media", 400);
    const staged = await stageMedia(request.body,length,request.signal,undefined,channel.businessId);
    const key = mediaKey(channel.channelConnectionId,providerId);
    try {
    if (await blocksPrivateContact(channel.businessId, existing.recordset[0].PhoneNormalized)) return jsonOk({ stored: false, ignored: true });
    return await withTransaction(async trx=>{
    await lockPrivacyStorage(trx,channel.businessId);
    const latest=await trx.query<{MediaStorageKey:string|null;IsCurrent:boolean}>(`SELECT m.MediaStorageKey,CAST(CASE WHEN m.MediaExpiredAtUtc IS NULL AND m.PrivacyPurgedAtUtc IS NULL AND EXISTS(SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
     AND EXISTS(SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=m.BusinessID AND pv.ConversationID=m.ConversationID) THEN 1 ELSE 0 END AS bit) IsCurrent
     FROM dbo.TblMessage m WITH(UPDLOCK,HOLDLOCK) WHERE m.BusinessID=@businessId AND m.ChannelConnectionID=@channelId AND m.ProviderMessageID=@providerId`,params);
    if(!latest.recordset[0]?.IsCurrent)return jsonOk({stored:false,ignored:true});
    if(latest.recordset[0].MediaStorageKey)return jsonOk({stored:true,duplicate:true});
    await staged.publish(key);
    const updated=await trx.execute(
      "UPDATE dbo.TblMessage SET MediaStorageKey=@key, MediaMimeType=@mime, MediaFileName=COALESCE(MediaFileName,@name), MediaSizeBytes=@size, MediaSha256=@sha256, MediaStoredAtUtc=SYSUTCDATETIME(), MediaStorageBackend=N'LOCAL' WHERE BusinessID=@businessId AND ChannelConnectionID=@channelId AND ProviderMessageID=@providerId AND MediaExpiredAtUtc IS NULL AND PrivacyPurgedAtUtc IS NULL AND MediaStorageKey IS NULL AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=TblMessage.BusinessID AND cm.MessageID=TblMessage.MessageID)",
      [...params,
        { name: "key", type: sql.NVarChar(128), value: key },
        { name: "mime", type: sql.NVarChar(128), value: mime },
        { name: "name", type: sql.NVarChar(256), value: fileName || null },
        { name: "size", type: sql.BigInt, value: staged.size },
        { name: "sha256", type: sql.VarBinary(32), value: Buffer.from(staged.sha256,"hex") },
      ],
    );
    // Do not remove a published object on an uncertain SQL outcome. Leave it
    // for a separate reconciliation pass; never acknowledge a failed commit.
    if(updated!==1)throw new MediaStorageError("MEDIA_RECONCILIATION_REQUIRED",409);
    return jsonOk({ stored: true, size:staged.size });
    });
    } finally { await staged.dispose(); }
  } catch (error) {
    if(error instanceof MediaStorageError)return jsonError("Media storage operation unavailable",error.status,{code:error.code});
    return handleApiError(error);
  }
}
