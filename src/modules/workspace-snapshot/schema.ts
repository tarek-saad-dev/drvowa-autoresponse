import { z } from "zod";

import { ALL_KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";

/**
 * Workspace Snapshot — portable JSON of everything the model has learned
 * for one business workspace, so the owner can download it, wipe/recreate
 * the workspace, and upload it back.
 *
 * v2 (current export): knowledge items carry their Milestone 2 validity
 * fields — status / version / supersedes / validFromUtc / validToUtc /
 * reviewAtUtc / aliases — so a restore no longer resurrects expired or
 * superseded knowledge as fresh ACTIVE v1 rows. `supersedes` is a
 * portable reference (base name + category + title + version), never a
 * raw KnowledgeItemID: IDs are regenerated on import and the link is
 * re-resolved against the imported/existing items.
 * v1 files (pre-validity exports) still import: parse upgrades them with
 * the exact defaults the old import produced in the DB (ACTIVE, version
 * 1, no window, no aliases, no supersedes link).
 *
 * Never contains credentials: no tokens, passwords, API keys, WhatsApp
 * session material, or verification hashes. Integration config is exported
 * only after secret-key sanitization (see service.ts).
 *
 * Conversation memory (M1 TblConversationMemory summaries/slots) and
 * customer fact memory (M4 TblCustomerFact + extraction watermark) are
 * derived per-customer data and are deliberately NOT exported: the strict
 * schema has no memory/customer-fact field, so an import can never
 * resurrect them. They are rebuilt lazily from new conversations after a
 * restore. Knowledge-gap events/drafts (M5 TblKnowledgeGapEvent /
 * TblKnowledgeGapDraft) are likewise NOT exported: gap history is
 * operational telemetry, and unreviewed drafts must never travel.
 */

export const SNAPSHOT_FORMAT = "drvo-workspace-snapshot";
/** Version written by export. Import also accepts v1 (see header). */
export const SNAPSHOT_VERSION = 2;
export const SNAPSHOT_SUPPORTED_VERSIONS = [1, 2] as const;

const nullableText = (max: number) => z.string().max(max).nullable();

export const snapshotBusinessSchema = z
  .object({
    name: z.string().min(1).max(200),
    slug: z.string().min(1).max(100),
    category: z.string().min(1).max(100),
    countryCode: z.string().length(2),
    locale: z.string().min(1).max(20),
    timezone: z.string().min(1).max(64),
  })
  .strict();

export const snapshotAgentSchema = z
  .object({
    name: z.string().min(1).max(200),
    roleTitle: z.string().min(1).max(200),
    language: z.string().min(1).max(32),
    dialect: nullableText(64),
    tone: nullableText(64),
    instructions: nullableText(100_000),
    isActive: z.boolean(),
  })
  .strict();

export const snapshotKnowledgeBaseSchema = z
  .object({
    name: z.string().min(1).max(200),
    isActive: z.boolean(),
  })
  .strict();

/**
 * Portable reference to another knowledge item in the same snapshot (or
 * already in the target workspace, for merge imports). Version is part
 * of the identity so a version chain (same base/category/title, v1
 * superseded by v2) resolves to the right predecessor.
 */
export const snapshotKnowledgeItemRefSchema = z
  .object({
    knowledgeBaseName: z.string().min(1).max(200),
    category: z.enum(
      ALL_KNOWLEDGE_CATEGORIES as [string, ...string[]],
    ),
    title: z.string().min(1).max(300),
    version: z.number().int().min(1).max(100_000),
  })
  .strict();

export type SnapshotKnowledgeItemRef = z.infer<
  typeof snapshotKnowledgeItemRefSchema
>;

/** Stable identity key for a knowledge item / supersedes reference. */
export function snapshotKnowledgeItemRefKey(
  ref: SnapshotKnowledgeItemRef,
): string {
  return [
    ref.knowledgeBaseName,
    ref.category,
    ref.title,
    String(ref.version),
  ].join("\u0000");
}

const snapshotKnowledgeItemBaseShape = {
  knowledgeBaseName: z.string().min(1).max(200),
  category: z.enum(
    ALL_KNOWLEDGE_CATEGORIES as [string, ...string[]],
  ),
  title: z.string().min(1).max(300),
  content: z.string().max(200_000),
  topicKey: nullableText(200),
  topicTitle: nullableText(300),
  isActive: z.boolean(),
};

export const snapshotKnowledgeItemSchema = z
  .object({
    ...snapshotKnowledgeItemBaseShape,
    /** Milestone 2 validity/versioning (migration 118 columns). */
    status: z.enum(["ACTIVE", "SUPERSEDED", "ARCHIVED"]),
    version: z.number().int().min(1).max(100_000),
    supersedes: snapshotKnowledgeItemRefSchema.nullable(),
    validFromUtc: z.string().datetime().nullable(),
    validToUtc: z.string().datetime().nullable(),
    reviewAtUtc: z.string().datetime().nullable(),
    aliases: z.array(z.string().min(1).max(100)).max(20),
  })
  .strict()
  .refine(
    (item) =>
      !item.validFromUtc
      || !item.validToUtc
      || Date.parse(item.validFromUtc) <= Date.parse(item.validToUtc),
    {
      message: "validFromUtc must be <= validToUtc",
      path: ["validToUtc"],
    },
  );

export type SnapshotKnowledgeItem = z.infer<
  typeof snapshotKnowledgeItemSchema
>;

/** v1 item shape: no validity fields (strict, so v1 files stay exact). */
export const snapshotKnowledgeItemV1Schema = z
  .object(snapshotKnowledgeItemBaseShape)
  .strict();

export const snapshotLocationSchema = z
  .object({
    name: z.string().min(1).max(200),
    code: nullableText(64),
    timezone: nullableText(64),
    addressLine: nullableText(300),
    city: nullableText(100),
    phone: nullableText(32),
    isActive: z.boolean(),
  })
  .strict();

export const snapshotChannelAiSettingSchema = z
  .object({
    /** Agent referenced by name; resolved against imported/existing agents. */
    agentName: z.string().min(1).max(200).nullable(),
    autoReplyEnabled: z.boolean(),
    debounceMs: z.number().int().min(0).max(10_000),
    humanTakeoverResumePolicy: z.string().min(1).max(64),
  })
  .strict();

export const snapshotPrivacySchema = z
  .object({
    mode: z.enum(["ALL", "BUSINESS_ONLY", "MANUAL"]).nullable(),
    retentionDays: z
      .union([
        z.literal(7),
        z.literal(30),
        z.literal(90),
        z.literal(180),
        z.literal(365),
      ])
      .nullable(),
    approvedPhones: z.array(z.string().regex(/^[0-9]{8,15}$/)).max(10_000),
    historyImportEnabled: z.boolean().nullable(),
  })
  .strict();

export const snapshotEscalationSchema = z
  .object({
    ownerPhone: nullableText(20),
    isEnabled: z.boolean(),
    // Verification state/hash intentionally excluded: after import the
    // owner must re-verify the phone before notifications resume.
  })
  .strict();

export const snapshotIntegrationSchema = z
  .object({
    type: z.string().min(1).max(64),
    status: z.enum(["PENDING", "ACTIVE", "INACTIVE", "ERROR"]),
    externalReference: nullableText(256),
    /** Non-secret config only; secret-looking keys are stripped on export
     *  and rejected/stripped again on import. */
    config: z.record(z.string(), z.unknown()).nullable(),
  })
  .strict();

export const snapshotContactSchema = z
  .object({
    externalContactKey: z.string().min(1).max(256),
    displayName: nullableText(200),
    phoneNormalized: nullableText(32),
  })
  .strict();

export const snapshotMessageSchema = z
  .object({
    direction: z.enum(["INBOUND", "OUTBOUND"]),
    provider: z.string().min(1).max(32),
    providerMessageId: z.string().min(1).max(256),
    contentType: z.enum(["TEXT", "UNKNOWN"]),
    textContent: nullableText(200_000),
    providerTimestampUtc: z.string().datetime().nullable(),
    receivedAtUtc: z.string().datetime(),
  })
  .strict();

export const snapshotConversationSchema = z
  .object({
    contactExternalKey: z.string().min(1).max(256),
    status: z.enum(["OPEN", "CLOSED"]),
    messages: z.array(snapshotMessageSchema).max(100_000),
  })
  .strict();

export const workspaceSnapshotSchema = z
  .object({
    format: z.literal(SNAPSHOT_FORMAT),
    version: z.literal(SNAPSHOT_VERSION),
    exportedAtUtc: z.string().datetime(),
    includes: z
      .object({
        contacts: z.boolean(),
        conversations: z.boolean(),
      })
      .strict(),
    business: snapshotBusinessSchema,
    agents: z.array(snapshotAgentSchema).max(1_000),
    knowledgeBases: z.array(snapshotKnowledgeBaseSchema).max(1_000),
    knowledgeItems: z.array(snapshotKnowledgeItemSchema).max(100_000),
    locations: z.array(snapshotLocationSchema).max(1_000),
    channelAiSetting: snapshotChannelAiSettingSchema.nullable(),
    privacy: snapshotPrivacySchema,
    escalation: snapshotEscalationSchema.nullable(),
    integrations: z.array(snapshotIntegrationSchema).max(1_000),
    contacts: z.array(snapshotContactSchema).max(500_000).optional(),
    conversations: z
      .array(snapshotConversationSchema)
      .max(500_000)
      .optional(),
  })
  .strict();

export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;

/** v1 snapshot: identical except version and validity-less items. */
export const workspaceSnapshotV1Schema = workspaceSnapshotSchema
  .extend({
    version: z.literal(1),
    knowledgeItems: z.array(snapshotKnowledgeItemV1Schema).max(100_000),
  })
  .strict();

export type WorkspaceSnapshotV1 = z.infer<
  typeof workspaceSnapshotV1Schema
>;

/**
 * Upgrade a v1 file to the current shape with the exact defaults the
 * old import produced (DB column defaults: ACTIVE / version 1 / no
 * validity window / no aliases / no supersedes link), so restoring an
 * old snapshot behaves exactly as it did before v2 existed.
 */
export function upgradeWorkspaceSnapshotV1(
  snapshot: WorkspaceSnapshotV1,
): WorkspaceSnapshot {
  return {
    ...snapshot,
    version: SNAPSHOT_VERSION,
    knowledgeItems: snapshot.knowledgeItems.map((item) => ({
      ...item,
      status: "ACTIVE" as const,
      version: 1,
      supersedes: null,
      validFromUtc: null,
      validToUtc: null,
      reviewAtUtc: null,
      aliases: [],
    })),
  };
}

export type SnapshotCounts = {
  agents: number;
  knowledgeBases: number;
  knowledgeItems: number;
  locations: number;
  integrations: number;
  contacts: number;
  conversations: number;
  messages: number;
};

export function snapshotCounts(snapshot: WorkspaceSnapshot): SnapshotCounts {
  return {
    agents: snapshot.agents.length,
    knowledgeBases: snapshot.knowledgeBases.length,
    knowledgeItems: snapshot.knowledgeItems.length,
    locations: snapshot.locations.length,
    integrations: snapshot.integrations.length,
    contacts: snapshot.contacts?.length ?? 0,
    conversations: snapshot.conversations?.length ?? 0,
    messages: (snapshot.conversations ?? []).reduce(
      (sum, c) => sum + c.messages.length,
      0,
    ),
  };
}
