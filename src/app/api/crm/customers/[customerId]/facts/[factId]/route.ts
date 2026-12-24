import { z } from "zod";

import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  deleteOwnerCustomerFact,
  editOwnerCustomerFact,
  serializeCustomerFact,
} from "@/modules/ai/customer-fact-owner";

type RouteContext = {
  params: Promise<{ customerId: string; factId: string }>;
};

const patchSchema = z
  .object({
    value: z.string().trim().min(2).max(200),
  })
  .strict();

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    assertRateLimit("crm-customer-facts-update:" + businessId, RATE_LIMITS.labelCampaignAction);
    const { customerId, factId } = await context.params;
    const safeCustomerId = z.string().uuid().parse(customerId);
    const safeFactId = z.string().uuid().parse(factId);
    const input = patchSchema.parse(await parseJsonBody(request));
    const facts = await editOwnerCustomerFact({
      businessId,
      userId: user.userId,
      customerId: safeCustomerId,
      factId: safeFactId,
      value: input.value,
    });
    return jsonOk({ facts: facts.map(serializeCustomerFact) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    assertRateLimit("crm-customer-facts-delete:" + businessId, RATE_LIMITS.labelCampaignAction);
    const { customerId, factId } = await context.params;
    const safeCustomerId = z.string().uuid().parse(customerId);
    const safeFactId = z.string().uuid().parse(factId);
    const result = await deleteOwnerCustomerFact({
      businessId,
      userId: user.userId,
      customerId: safeCustomerId,
      factId: safeFactId,
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
