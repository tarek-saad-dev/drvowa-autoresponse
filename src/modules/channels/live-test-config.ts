import { query, sql } from "@/lib/db";
import { ConflictError, ValidationError } from "@/lib/tenancy/errors";
import { normalizeLiveTestPhone } from "./live-test-phone";

type ConfigRow = { PhoneE164: string | null; Revision: number; UpdatedAtUtc: Date | null };
export type LiveTestConfig = {
  phone: string | null;
  revision: number;
  updatedAt: string | null;
  operational: false;
};
function toConfig(row: ConfigRow | undefined): LiveTestConfig {
  if (!row) throw new Error("WhatsApp live test configuration missing");
  return { phone: row.PhoneE164, revision: row.Revision,
    updatedAt: row.UpdatedAtUtc?.toISOString() ?? null, operational: false };
}
export async function getLiveTestConfig(): Promise<LiveTestConfig> {
  const result = await query<ConfigRow>(
    "SELECT PhoneE164, Revision, UpdatedAtUtc FROM dbo.TblWhatsAppLiveTestConfig WHERE ConfigID=1",
  );
  return toConfig(result.recordset[0]);
}
export async function updateLiveTestConfig(params: {
  phone: string | null; revision: number; userId: string;
}): Promise<LiveTestConfig> {
  const phone = params.phone === null ? null : normalizeLiveTestPhone(params.phone);
  if (params.phone !== null && !phone) throw new ValidationError("اكتب رقم واتساب صحيح بصيغة دولية أو رقم موبايل مصري.");
  const result = await query<ConfigRow>(
    `UPDATE dbo.TblWhatsAppLiveTestConfig
      SET PhoneE164=@phone, Revision=Revision+1, UpdatedAtUtc=SYSUTCDATETIME(), UpdatedByUserID=@userId
      OUTPUT inserted.PhoneE164, inserted.Revision, inserted.UpdatedAtUtc
      WHERE ConfigID=1 AND Revision=@revision`,
    [
      { name: "phone", type: sql.VarChar(16), value: phone },
      { name: "revision", type: sql.Int, value: params.revision },
      { name: "userId", type: sql.UniqueIdentifier, value: params.userId },
    ],
  );
  if (!result.recordset[0]) throw new ConflictError("الإعدادات اتغيرت. حدّث الصفحة وحاول تاني.");
  return toConfig(result.recordset[0]);
}
