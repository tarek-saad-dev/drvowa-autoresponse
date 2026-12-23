import { z } from "zod";

import { ALL_KNOWLEDGE_CATEGORIES } from "@/constants/knowledge";
import {
  KNOWLEDGE_CONTENT_MAX,
  KNOWLEDGE_TITLE_MAX,
} from "@/constants/field-limits";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import {
  approveGapDraft,
  rejectGapDraft,
  serializeGapDraft,
} from "@/modules/ai/knowledge-gap-service";

type RouteContext = { params: Promise<{ draftId: string }> };

const reviewSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    title: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX).optional(),
    // Approval requires the owner's real answer; the service refuses
    // placeholder/empty content so nothing invented becomes knowledge.
    content: z.string().trim().max(KNOWLEDGE_CONTENT_MAX).optional(),
    category: z.enum(ALL_KNOWLEDGE_CATEGORIES).optional(),
  })
  .strict();

/** Human review of a gap draft: approve into INACTIVE knowledge, or reject. */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    await requireBusinessRole(user.userId, businessId, ["OWNER", "ADMIN"]);
    assertRateLimit(
      "knowledge-gap-draft-review:" + businessId,
      RATE_LIMITS.labelCampaignAction,
    );
    const { draftId } = await context.params;
    const safeId = z.string().uuid().parse(draftId);
    const input = reviewSchema.parse(await parseJsonBody(request));
    if (input.action === "reject") {
      const { draft } = await rejectGapDraft({
        businessId,
        userId: user.userId,
        draftId: safeId,
      });
      return jsonOk({ draft: serializeGapDraft(draft) });
    }
    const { draft, knowledgeItemId } = await approveGapDraft({
      businessId,
      userId: user.userId,
      draftId: safeId,
      title: input.title,
      content: input.content ?? "",
      category: input.category,
    });
    return jsonOk(
      { draft: serializeGapDraft(draft), knowledgeItemId },
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
