import { ValidationError } from "@/lib/tenancy/errors";
import { writeAuditEvent } from "@/modules/audit/service";

import {
  applyWorkspaceSnapshot,
  readWorkspaceSnapshotData,
  type SnapshotImportMode,
  type SnapshotImportResult,
  type SnapshotInclude,
} from "./repository";
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_SUPPORTED_VERSIONS,
  SNAPSHOT_VERSION,
  snapshotCounts,
  upgradeWorkspaceSnapshotV1,
  workspaceSnapshotSchema,
  workspaceSnapshotV1Schema,
  type SnapshotCounts,
  type WorkspaceSnapshot,
} from "./schema";

export type { SnapshotImportMode, SnapshotImportResult, SnapshotInclude };

const SECRET_KEY_PATTERN =
  /(password|passwd|secret|token|api[-_]?key|authorization|credential|private[-_]?key|session|cookie|hash)/i;

/** Deep-strips secret-looking keys from integration config. */
export function sanitizeIntegrationConfig(
  config: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!config) return null;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (SECRET_KEY_PATTERN.test(key)) continue;
        out[key] = walk(v);
      }
      return out;
    }
    return value;
  };
  return walk(config) as Record<string, unknown>;
}

function sanitizeSnapshotSecrets(
  snapshot: WorkspaceSnapshot,
): WorkspaceSnapshot {
  return {
    ...snapshot,
    integrations: snapshot.integrations.map((i) => ({
      ...i,
      config: sanitizeIntegrationConfig(i.config),
    })),
  };
}

export async function exportWorkspaceSnapshot(params: {
  businessId: string;
  actorUserId: string;
  include: SnapshotInclude;
}): Promise<WorkspaceSnapshot> {
  const data = await readWorkspaceSnapshotData({
    businessId: params.businessId,
    include: params.include,
  });
  const snapshot = sanitizeSnapshotSecrets({
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    exportedAtUtc: new Date().toISOString(),
    includes: params.include,
    ...data,
  });
  // Validate our own output before handing it to the owner.
  const parsed = workspaceSnapshotSchema.parse(snapshot);
  await writeAuditEvent({
    businessId: params.businessId,
    actorUserId: params.actorUserId,
    action: "workspace_snapshot.exported",
    entityType: "business",
    entityId: params.businessId,
    metadata: {
      includes: params.include,
      counts: snapshotCounts(parsed),
    },
  });
  return parsed;
}

/** Strict parse with Arabic, user-facing validation errors. */
export function parseWorkspaceSnapshot(input: unknown): WorkspaceSnapshot {
  if (!input || typeof input !== "object") {
    throw new ValidationError("الملف ليس JSON صالحًا لنسخة مساحة عمل.");
  }
  const record = input as Record<string, unknown>;
  if (record.format !== SNAPSHOT_FORMAT) {
    throw new ValidationError(
      "هذا الملف ليس نسخة مساحة عمل درڤو (format غير معروف).",
    );
  }
  if (
    !(SNAPSHOT_SUPPORTED_VERSIONS as readonly unknown[]).includes(
      record.version,
    )
  ) {
    throw new ValidationError(
      `إصدار النسخة غير مدعوم: ${String(record.version)}. الإصدارات المدعومة حاليًا ${SNAPSHOT_SUPPORTED_VERSIONS.join(" و")}.`,
    );
  }
  // v1 files (no knowledge validity fields) are upgraded with the old
  // import defaults; v2 is the current export shape.
  const result =
    record.version === 1
      ? workspaceSnapshotV1Schema.safeParse(input)
      : workspaceSnapshotSchema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "snapshot";
    throw new ValidationError(
      `بنية النسخة غير صالحة عند «${path}»: ${issue?.message ?? "قيمة غير متوقعة"}`,
    );
  }
  const snapshot =
    record.version === 1
      ? upgradeWorkspaceSnapshotV1(
          result.data as Parameters<typeof upgradeWorkspaceSnapshotV1>[0],
        )
      : (result.data as WorkspaceSnapshot);
  return sanitizeSnapshotSecrets(snapshot);
}

export type SnapshotPreview = {
  businessName: string;
  exportedAtUtc: string;
  includes: SnapshotInclude;
  counts: SnapshotCounts;
  warnings: string[];
};

export function previewWorkspaceSnapshot(
  snapshot: WorkspaceSnapshot,
): SnapshotPreview {
  const counts = snapshotCounts(snapshot);
  const warnings: string[] = [];
  if (counts.contacts > 0 || counts.conversations > 0) {
    warnings.push(
      "النسخة تحتوي جهات اتصال/محادثات. ستُدمج (لا تُحذف) وتحتاج رقم واتساب مربوطًا في مساحة العمل الحالية، وإلا ستُتخطى.",
    );
  }
  if (snapshot.escalation?.ownerPhone) {
    warnings.push(
      "رقم تنبيهات التصعيد سيحتاج إعادة تحقق بعد الاستيراد قبل استئناف الإشعارات.",
    );
  }
  if (snapshot.channelAiSetting) {
    warnings.push(
      "إعدادات الرد التلقائي تُطبق فقط إذا كان هناك رقم واتساب مربوط وموظف ذكي مطابق في مساحة العمل الحالية.",
    );
  }
  warnings.push(
    "بيانات الاعتماد والتوكنات وجلسة الواتساب ليست في النسخة أصلًا، وستحتاج إعادة ربط/إدخال بعد النقل.",
  );
  return {
    businessName: snapshot.business.name,
    exportedAtUtc: snapshot.exportedAtUtc,
    includes: snapshot.includes,
    counts,
    warnings,
  };
}

export async function importWorkspaceSnapshot(params: {
  businessId: string;
  actorUserId: string;
  snapshot: WorkspaceSnapshot;
  mode: SnapshotImportMode;
}): Promise<SnapshotImportResult> {
  return applyWorkspaceSnapshot(params);
}
