import { query, sql } from "@/lib/db";
import { ConflictError, ValidationError } from "@/lib/tenancy/errors";
import { normalizeLiveTestPhone } from "./live-test-phone";

type ConfigRow = { Enabled:boolean; DiagnosticChannelConnectionID:string|null; PhoneE164: string | null; Revision: number; UpdatedAtUtc: Date | null };
export type LiveTestConfig = {
  phone: string | null;
  revision: number;
  updatedAt: string | null;
  enabled: boolean;
  diagnosticChannelConnectionId: string|null;
  operational: false;
};
function toConfig(row: ConfigRow | undefined): LiveTestConfig {
  if (!row) throw new Error("WhatsApp live test configuration missing");
  return { phone: row.PhoneE164, revision: row.Revision,
    updatedAt: row.UpdatedAtUtc?.toISOString() ?? null, enabled: Boolean(row.Enabled),
    diagnosticChannelConnectionId:row.DiagnosticChannelConnectionID?.toLowerCase()??null, operational: false };
}
export async function getLiveTestConfig(): Promise<LiveTestConfig> {
  const result = await query<ConfigRow>(
    "SELECT PhoneE164, Revision, UpdatedAtUtc,Enabled,DiagnosticChannelConnectionID FROM dbo.TblWhatsAppLiveTestConfig WHERE ConfigID=1",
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
      SET PhoneE164=@phone, Enabled=0, DiagnosticChannelConnectionID=NULL, Revision=Revision+1, UpdatedAtUtc=SYSUTCDATETIME(), UpdatedByUserID=@userId
      OUTPUT inserted.PhoneE164, inserted.Revision, inserted.UpdatedAtUtc,inserted.Enabled,inserted.DiagnosticChannelConnectionID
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

/** Identity and pilot gates are validated by the admin service before enabling.
 * Revision fencing prevents a stale identity check from enabling a new phone.
 */
export async function setLiveTestEnabled(params:{enabled:boolean;channelConnectionId:string|null;revision:number;userId:string}):Promise<LiveTestConfig>{
 const result=await query<ConfigRow>(
  `UPDATE dbo.TblWhatsAppLiveTestConfig SET Enabled=@enabled,DiagnosticChannelConnectionID=@channel,
    Revision=Revision+1,UpdatedAtUtc=SYSUTCDATETIME(),UpdatedByUserID=@userId
    OUTPUT inserted.PhoneE164,inserted.Revision,inserted.UpdatedAtUtc,inserted.Enabled,inserted.DiagnosticChannelConnectionID
    WHERE ConfigID=1 AND Revision=@revision AND (@enabled=0 OR PhoneE164 IS NOT NULL)`,
  [{name:"enabled",type:sql.Bit,value:params.enabled},{name:"channel",type:sql.UniqueIdentifier,value:params.enabled?params.channelConnectionId:null},
   {name:"revision",type:sql.Int,value:params.revision},{name:"userId",type:sql.UniqueIdentifier,value:params.userId}]);
 if(!result.recordset[0])throw new ConflictError("الإعدادات اتغيرت. حدّث الصفحة.");
 return toConfig(result.recordset[0]);
}
