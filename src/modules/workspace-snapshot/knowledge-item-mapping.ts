import {
  parseAliasesJson,
  serializeAliases,
} from "@/modules/knowledge/validity";
import type { KnowledgeItemStatus } from "@/types/domain";

import {
  snapshotKnowledgeItemRefKey,
  type SnapshotKnowledgeItem,
} from "./schema";

/**
 * Pure row ↔ snapshot mapping for knowledge items, split out of the
 * repository so the validity/aliases round-trip is unit-testable
 * without a database. The repository owns SQL; this owns field shape.
 */

/** Export query row (TblKnowledgeItem + base + superseded predecessor). */
export type KnowledgeItemSnapshotRow = {
  KnowledgeBaseName: string;
  Category: string;
  Title: string;
  Content: string;
  TopicKey: string | null;
  TopicTitle: string | null;
  IsActive: boolean;
  Status: string | null;
  Version: number | null;
  ValidFromUtc: Date | null;
  ValidToUtc: Date | null;
  ReviewAtUtc: Date | null;
  AliasesJson: string | null;
  SupersedesBaseName: string | null;
  SupersedesCategory: string | null;
  SupersedesTitle: string | null;
  SupersedesVersion: number | null;
};

function isoOrNull(value: Date | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

export function snapshotKnowledgeItemFromRow(
  row: KnowledgeItemSnapshotRow,
): SnapshotKnowledgeItem {
  return {
    knowledgeBaseName: row.KnowledgeBaseName,
    category: row.Category,
    title: row.Title,
    content: row.Content,
    topicKey: row.TopicKey,
    topicTitle: row.TopicTitle,
    isActive: Boolean(row.IsActive),
    status: (row.Status ?? "ACTIVE") as KnowledgeItemStatus,
    version: row.Version ?? 1,
    supersedes:
      row.SupersedesBaseName
      && row.SupersedesCategory
      && row.SupersedesTitle
        ? {
            knowledgeBaseName: row.SupersedesBaseName,
            category: row.SupersedesCategory,
            title: row.SupersedesTitle,
            version: row.SupersedesVersion ?? 1,
          }
        : null,
    validFromUtc: isoOrNull(row.ValidFromUtc),
    validToUtc: isoOrNull(row.ValidToUtc),
    reviewAtUtc: isoOrNull(row.ReviewAtUtc),
    aliases: parseAliasesJson(row.AliasesJson),
  };
}

/** Column values for the import INSERT/UPDATE (supersedes resolved later). */
export type KnowledgeItemImportValues = {
  status: KnowledgeItemStatus;
  version: number;
  validFromUtc: Date | null;
  validToUtc: Date | null;
  reviewAtUtc: Date | null;
  aliasesJson: string | null;
};

export function knowledgeItemImportValues(
  item: SnapshotKnowledgeItem,
): KnowledgeItemImportValues {
  return {
    status: item.status,
    version: item.version,
    validFromUtc: item.validFromUtc ? new Date(item.validFromUtc) : null,
    validToUtc: item.validToUtc ? new Date(item.validToUtc) : null,
    reviewAtUtc: item.reviewAtUtc ? new Date(item.reviewAtUtc) : null,
    aliasesJson: serializeAliases(item.aliases),
  };
}

/**
 * Resolve supersedes references to target-workspace item IDs after all
 * items exist. A reference that resolves to nothing (predecessor not in
 * the snapshot and not already in the workspace) or to the item itself
 * is dropped and counted — the history link is lost, but a restore must
 * not fail wholesale over it; the count surfaces in the import result
 * and audit metadata.
 */
export function resolveSupersedesLinks(params: {
  items: Array<{ item: SnapshotKnowledgeItem; knowledgeItemId: string }>;
  /** Ref key → existing/imported item ID (first match wins). */
  idByRefKey: Map<string, string>;
}): {
  links: Array<{ knowledgeItemId: string; supersedesId: string }>;
  dropped: number;
} {
  const links: Array<{ knowledgeItemId: string; supersedesId: string }> = [];
  let dropped = 0;
  for (const { item, knowledgeItemId } of params.items) {
    if (!item.supersedes) continue;
    const supersedesId = params.idByRefKey.get(
      snapshotKnowledgeItemRefKey(item.supersedes),
    );
    if (!supersedesId || supersedesId === knowledgeItemId) {
      dropped += 1;
      continue;
    }
    links.push({ knowledgeItemId, supersedesId });
  }
  return { links, dropped };
}
