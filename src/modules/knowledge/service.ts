import type { KnowledgeCategory } from "@/constants/knowledge";
import type { TransactionClient } from "@/lib/db";
import { NotFoundError } from "@/lib/tenancy/errors";
import { withResourceLimitGate } from "@/modules/billing/entitlements";
import type {
  KnowledgeBase,
  KnowledgeItem,
  KnowledgeItemStatus,
} from "@/types/domain";

import * as repo from "./repository";
import {
  normalizeAliases,
  selectItemsDueForReview,
  type KnowledgeItemDueForReview,
} from "./validity";

export type { KnowledgeItemDueForReview };

type ValidityInput = {
  status?: KnowledgeItemStatus;
  supersedesId?: string | null;
  validFromUtc?: Date | null;
  validToUtc?: Date | null;
  reviewAtUtc?: Date | null;
  aliases?: string[];
};

function assertValidityWindow(input: ValidityInput): void {
  if (
    input.validFromUtc
    && input.validToUtc
    && input.validFromUtc.getTime() > input.validToUtc.getTime()
  ) {
    throw new Error("KNOWLEDGE_VALIDITY_WINDOW_INVALID");
  }
}

export async function ensureDefaultKnowledgeBase(
  params: {
    businessId: string;
    name?: string;
  },
  trx?: TransactionClient,
): Promise<KnowledgeBase> {
  const existing = await repo.findDefaultKnowledgeBase(
    {
      businessId: params.businessId,
    },
    trx,
  );
  if (existing) {
    return existing;
  }

  return repo.createKnowledgeBase(
    {
      businessId: params.businessId,
      name: params.name?.trim() || "Default",
    },
    trx,
  );
}

export async function listItems(
  params: {
    businessId: string;
    includeInactive?: boolean;
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem[]> {
  return repo.listKnowledgeItems(
    {
      businessId: params.businessId,
      includeInactive: params.includeInactive,
    },
    trx,
  );
}

/**
 * Owner review queue: items expiring within `withinDays` (expired ones
 * included) or due for review. Read-only; no alert is sent from here.
 */
export async function listItemsDueForReview(params: {
  businessId: string;
  now?: Date;
  withinDays?: number;
}): Promise<KnowledgeItemDueForReview[]> {
  const items = await repo.listKnowledgeItemsDueForReview(params);
  return selectItemsDueForReview({
    items,
    now: params.now,
    withinDays: params.withinDays,
  });
}

export async function createItem(
  params: {
    businessId: string;
    category: KnowledgeCategory;
    title: string;
    content: string;
    topicKey?: string | null;
    topicTitle?: string | null;
    knowledgeBaseId?: string;
    isActive?: boolean;
  } & ValidityInput,
): Promise<KnowledgeItem> {
  assertValidityWindow(params);
  const base = params.knowledgeBaseId
    ? { knowledgeBaseId: params.knowledgeBaseId }
    : await ensureDefaultKnowledgeBase({ businessId: params.businessId });

  // Superseding: the new row continues the version chain and the old
  // row is retired (SUPERSEDED + inactive) but kept for history.
  let version = 1;
  if (params.supersedesId) {
    const superseded = await repo.getKnowledgeItem({
      businessId: params.businessId,
      knowledgeItemId: params.supersedesId,
    });
    if (!superseded) {
      throw new NotFoundError("Superseded knowledge item not found");
    }
    version = (superseded.version ?? 1) + 1;
  }

  const payload = {
    businessId: params.businessId,
    knowledgeBaseId: base.knowledgeBaseId,
    category: params.category,
    title: params.title.trim(),
    content: params.content.trim(),
    topicKey: params.topicKey?.trim() || null,
    topicTitle: params.topicTitle?.trim() || null,
    status: params.status ?? ("ACTIVE" as KnowledgeItemStatus),
    version,
    supersedesId: params.supersedesId ?? null,
    validFromUtc: params.validFromUtc ?? null,
    validToUtc: params.validToUtc ?? null,
    reviewAtUtc: params.reviewAtUtc ?? null,
    aliases: normalizeAliases(params.aliases),
  };

  const isActive = params.isActive ?? true;
  const created = !isActive
    ? await repo.createKnowledgeItem({ ...payload, isActive: false })
    : await withResourceLimitGate({
        businessId: params.businessId,
        kind: "knowledge_active",
        createFn: (trx) =>
          repo.createKnowledgeItem({ ...payload, isActive: true }, trx),
      });

  if (params.supersedesId) {
    await repo.updateKnowledgeItem({
      businessId: params.businessId,
      knowledgeItemId: params.supersedesId,
      status: "SUPERSEDED",
      isActive: false,
    });
  }
  return created;
}

export async function updateItem(
  params: {
    businessId: string;
    knowledgeItemId: string;
    category?: KnowledgeCategory;
    title?: string;
    content?: string;
    topicKey?: string | null;
    topicTitle?: string | null;
    isActive?: boolean;
  } & ValidityInput,
): Promise<KnowledgeItem> {
  assertValidityWindow(params);
  const existing = await repo.getKnowledgeItem({
    businessId: params.businessId,
    knowledgeItemId: params.knowledgeItemId,
  });
  if (!existing) {
    throw new NotFoundError("Knowledge item not found");
  }

  const nextActive = params.isActive ?? existing.isActive;
  const activating = !existing.isActive && nextActive === true;

  if (activating) {
    return withResourceLimitGate({
      businessId: params.businessId,
      kind: "knowledge_active",
      createFn: async (trx) => {
        const updated = await repo.updateKnowledgeItem(
          {
            businessId: params.businessId,
            knowledgeItemId: params.knowledgeItemId,
            category: params.category,
            title: params.title?.trim(),
            content: params.content?.trim(),
            topicKey: params.topicKey === undefined ? undefined : params.topicKey?.trim() || null,
            topicTitle: params.topicTitle === undefined ? undefined : params.topicTitle?.trim() || null,
            isActive: true,
            status: params.status,
            supersedesId: params.supersedesId,
            validFromUtc: params.validFromUtc,
            validToUtc: params.validToUtc,
            reviewAtUtc: params.reviewAtUtc,
            aliases:
              params.aliases === undefined
                ? undefined
                : normalizeAliases(params.aliases),
          },
          trx,
        );
        if (!updated) {
          throw new NotFoundError("Knowledge item not found");
        }
        return updated;
      },
    });
  }

  const updated = await repo.updateKnowledgeItem({
    businessId: params.businessId,
    knowledgeItemId: params.knowledgeItemId,
    category: params.category,
    title: params.title?.trim(),
    content: params.content?.trim(),
    topicKey: params.topicKey === undefined ? undefined : params.topicKey?.trim() || null,
    topicTitle: params.topicTitle === undefined ? undefined : params.topicTitle?.trim() || null,
    isActive: params.isActive,
    status: params.status,
    supersedesId: params.supersedesId,
    validFromUtc: params.validFromUtc,
    validToUtc: params.validToUtc,
    reviewAtUtc: params.reviewAtUtc,
    aliases:
      params.aliases === undefined
        ? undefined
        : normalizeAliases(params.aliases),
  });
  if (!updated) {
    throw new NotFoundError("Knowledge item not found");
  }
  return updated;
}

export async function deactivateItem(params: {
  businessId: string;
  knowledgeItemId: string;
}): Promise<KnowledgeItem> {
  return updateItem({
    businessId: params.businessId,
    knowledgeItemId: params.knowledgeItemId,
    isActive: false,
  });
}
