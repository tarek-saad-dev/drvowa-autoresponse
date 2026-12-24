import { z } from "zod";

import { ALL_KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";
import {
  KNOWLEDGE_CONTENT_MAX,
  KNOWLEDGE_TITLE_MAX,
} from "@/constants/field-limits";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import {
  createItem,
  listItems,
  listItemsDueForReview,
} from "@/modules/knowledge/service";

const createSchema = z.object({
  businessId: z.string().uuid().optional(),
  category: z.enum(ALL_KNOWLEDGE_CATEGORIES),
  title: z.string().min(1, "Title is required").max(KNOWLEDGE_TITLE_MAX),
  content: z.string().min(1, "Content is required").max(KNOWLEDGE_CONTENT_MAX),
  topicKey: z.string().max(200).nullable().optional(),
  topicTitle: z.string().max(300).nullable().optional(),
  knowledgeBaseId: z.string().uuid().optional(),
  status: z.enum(["ACTIVE", "SUPERSEDED", "ARCHIVED"]).optional(),
  supersedesId: z.string().uuid().nullable().optional(),
  validFromUtc: z.string().datetime().nullable().optional(),
  validToUtc: z.string().datetime().nullable().optional(),
  reviewAtUtc: z.string().datetime().nullable().optional(),
  aliases: z.array(z.string().max(100)).max(20).optional(),
});

const toDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : new Date(value);


export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const queryBusinessId = url.searchParams.get("businessId");
    const includeInactive = url.searchParams.get("includeInactive") === "1";
    const { businessId } = await requireApiBusiness({
      businessId: queryBusinessId,
    });
    // Owner review queue (read-only; no alert is sent): items expiring
    // soon/already expired or due for review within `withinDays`.
    if (url.searchParams.get("dueForReview") === "1") {
      const rawWithinDays = Number(url.searchParams.get("withinDays") ?? 14);
      const withinDays = Number.isFinite(rawWithinDays)
        ? Math.min(90, Math.max(0, Math.trunc(rawWithinDays)))
        : 14;
      const due = await listItemsDueForReview({ businessId, withinDays });
      return jsonOk({
        items: due.map((entry) => ({
          ...entry.item,
          reviewReasons: entry.reasons,
          reviewDueAtUtc: entry.dueAtUtc,
        })),
      });
    }
    const items = await listItems({ businessId, includeInactive });
    return jsonOk({ items });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await parseJsonBody(request);
    const input = createSchema.parse(body);
    const { businessId } = await requireApiBusiness({
      businessId: input.businessId,
    });

    const item = await createItem({
      businessId,
      category: input.category,
      title: input.title,
      content: input.content,
      topicKey: input.topicKey,
      topicTitle: input.topicTitle,
      knowledgeBaseId: input.knowledgeBaseId,
      status: input.status,
      supersedesId: input.supersedesId,
      validFromUtc: toDate(input.validFromUtc),
      validToUtc: toDate(input.validToUtc),
      reviewAtUtc: toDate(input.reviewAtUtc),
      aliases: input.aliases,
    });

    return jsonOk({ item }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
