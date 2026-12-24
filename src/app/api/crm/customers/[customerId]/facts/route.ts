import { z } from "zod";

import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { CUSTOMER_FACT_TYPES } from "@/modules/ai/customer-facts";
import {
  addOwnerCustomerFact,
  forgetOwnerCustomerMemory,
  listOwnerCustomerFacts,
  listOwnerCustomerFactsAsOf,
  serializeCustomerFact,
} from "@/modules/ai/customer-fact-owner";

type RouteContext = { params: Promise<{ customerId: string }> };

const createSchema = z
  .object({
    contactId: z.string().uuid().nullable().optional(),
    factType: z.enum(CUSTOMER_FACT_TYPES),
    value: z.string().trim().min(2).max(200),
  })
  .strict();

export async function GET(request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    const { customerId } = await context.params;
    const safeId = z.string().uuid().parse(customerId);
    const url = new URL(request.url);
    // M6 temporal query: ?asOf=<ISO date> = facts true at that instant.
    const asOfRaw = url.searchParams.get("asOf");
    if (asOfRaw) {
      const atUtc = new Date(asOfRaw);
      if (Number.isNaN(atUtc.getTime())) {
        throw new z.ZodError([
          { code: "custom", path: ["asOf"], message: "Invalid asOf date" },
        ]);
      }
      const { facts, contactIds } = await listOwnerCustomerFactsAsOf({
        businessId,
        userId: user.userId,
        customerId: safeId,
        atUtc,
      });
      return jsonOk({
        facts: facts.map(serializeCustomerFact),
        contactIds,
        asOfUtc: atUtc.toISOString(),
      });
    }
    const includeHistory = url.searchParams.get("history") === "1";
    const { facts, contactIds } = await listOwnerCustomerFacts({
      businessId,
      userId: user.userId,
      customerId: safeId,
      includeHistory,
    });
    return jsonOk({ facts: facts.map(serializeCustomerFact), contactIds });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    assertRateLimit("crm-customer-facts-create:" + businessId, RATE_LIMITS.labelCampaignAction);
    const { customerId } = await context.params;
    const safeId = z.string().uuid().parse(customerId);
    const input = createSchema.parse(await parseJsonBody(request));
    const facts = await addOwnerCustomerFact({
      businessId,
      userId: user.userId,
      customerId: safeId,
      contactId: input.contactId ?? null,
      factType: input.factType,
      value: input.value,
    });
    return jsonOk({ facts: facts.map(serializeCustomerFact) }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Explicit privacy erasure: forget all derived memory of this customer. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { user, businessId } = await requireApiBusiness();
    assertRateLimit("crm-customer-facts-forget:" + businessId, RATE_LIMITS.labelCampaignAction);
    const { customerId } = await context.params;
    const safeId = z.string().uuid().parse(customerId);
    const result = await forgetOwnerCustomerMemory({
      businessId,
      userId: user.userId,
      customerId: safeId,
    });
    return jsonOk({ forgotten: result });
  } catch (error) {
    return handleApiError(error);
  }
}
