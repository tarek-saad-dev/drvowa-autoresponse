import { z } from "zod";

import { ALL_KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";
import {
  KNOWLEDGE_CONTENT_MAX,
  KNOWLEDGE_TITLE_MAX,
} from "@/constants/field-limits";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { deactivateItem, updateItem } from "@/modules/knowledge/service";

const updateSchema = z.object({
  businessId: z.string().uuid().optional(),
  category: z.enum(ALL_KNOWLEDGE_CATEGORIES).optional(),
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX).optional(),
  content: z.string().min(1).max(KNOWLEDGE_CONTENT_MAX).optional(),
  isActive: z.boolean().optional(),
  status: z.enum(["ACTIVE", "SUPERSEDED", "ARCHIVED"]).optional(),
  supersedesId: z.string().uuid().nullable().optional(),
  validFromUtc: z.string().datetime().nullable().optional(),
  validToUtc: z.string().datetime().nullable().optional(),
  reviewAtUtc: z.string().datetime().nullable().optional(),
  aliases: z.array(z.string().max(100)).max(20).optional(),
});

const toDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : new Date(value);


type RouteContext = {
  params: Promise<{ knowledgeItemId: string }>;
};

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { knowledgeItemId } = await context.params;
    const body = await parseJsonBody(request);
    const input = updateSchema.parse(body);
    const { businessId } = await requireApiBusiness({
      businessId: input.businessId,
    });

    const item = await updateItem({
      businessId,
      knowledgeItemId,
      category: input.category,
      title: input.title,
      content: input.content,
      isActive: input.isActive,
      status: input.status,
      supersedesId: input.supersedesId,
      validFromUtc: toDate(input.validFromUtc),
      validToUtc: toDate(input.validToUtc),
      reviewAtUtc: toDate(input.reviewAtUtc),
      aliases: input.aliases,
    });

    return jsonOk({ item });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const { knowledgeItemId } = await context.params;
    const url = new URL(request.url);
    const queryBusinessId = url.searchParams.get("businessId");
    let bodyBusinessId: string | undefined;
    try {
      const body = (await request.json()) as { businessId?: string };
      bodyBusinessId = body?.businessId;
    } catch {
      bodyBusinessId = undefined;
    }

    const { businessId } = await requireApiBusiness({
      businessId: bodyBusinessId ?? queryBusinessId,
    });

    const item = await deactivateItem({ businessId, knowledgeItemId });
    return jsonOk({ item });
  } catch (error) {
    return handleApiError(error);
  }
}
