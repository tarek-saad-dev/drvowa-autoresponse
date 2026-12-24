/**
 * Milestone 4 — owner-facing customer fact operations (dashboard API).
 *
 * Authorization mirrors the CRM customer routes: an active business
 * membership to read (MEMBER only for customers assigned to them), OWNER
 * or ADMIN to write. Every fact operation is additionally scoped to
 * WhatsApp contacts actually linked to that CRM customer in this tenant,
 * so a fact id from another customer/tenant can never be read, edited,
 * or deleted through this surface.
 *
 * Owner edits go through the same planner as extraction (singleton
 * supersede with temporal invalidation, sensitive screening) with
 * source=OWNER_EDIT and confidence=1. Owner deletion of one fact and
 * "forget this customer" are explicit privacy erasure: hard delete.
 */

import { normalizeUuid } from "@/lib/ids/uuid";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/tenancy/errors";
import { getCustomerById } from "@/modules/crm/repository";
import {
  requireCrmMembership,
  requireCrmWriteAccess,
} from "@/modules/crm/service";

import {
  planFactOps,
  screenFactValue,
  type CustomerFact,
  type CustomerFactType,
} from "./customer-facts";
import {
  applyCustomerFactPlan,
  forgetCustomerMemory,
  hardDeleteCustomerFact,
  listActiveCustomerFacts,
  listCustomerFactsAsOf,
  listContactIdsForCrmCustomer,
  listCustomerFactsForCrmCustomer,
  type ForgetCustomerMemoryResult,
} from "./customer-fact-repository";

async function assertCustomerAccess(params: {
  businessId: string;
  userId: string;
  customerId: string;
  write: boolean;
}): Promise<{ contactIds: string[] }> {
  const membership = params.write
    ? await requireCrmWriteAccess(params)
    : await requireCrmMembership(params);
  const customer = await getCustomerById({
    businessId: params.businessId,
    customerId: params.customerId,
  });
  if (!customer) throw new NotFoundError("العميل غير موجود");
  if (
    membership.role !== "OWNER"
    && membership.role !== "ADMIN"
    && customer.assignedUserId !== params.userId
  ) {
    throw new ForbiddenError("يمكنك عرض العملاء المسندين إليك فقط");
  }
  const contactIds = await listContactIdsForCrmCustomer(params);
  return { contactIds };
}

/**
 * Defense in depth behind the SQL scope: only facts of this tenant and
 * of contacts actually linked to this CRM customer may leave this
 * surface — identical fact/contact ids in another tenant never match.
 */
function inScopeFacts(
  facts: CustomerFact[],
  businessId: string,
  contactIds: string[],
): CustomerFact[] {
  const contacts = new Set(contactIds.map(normalizeUuid));
  return facts.filter(
    (fact) =>
      normalizeUuid(fact.businessId) === normalizeUuid(businessId)
      && contacts.has(normalizeUuid(fact.contactId)),
  );
}

export async function listOwnerCustomerFacts(params: {
  businessId: string;
  userId: string;
  customerId: string;
  includeHistory: boolean;
}): Promise<{ facts: CustomerFact[]; contactIds: string[] }> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: false });
  const facts = inScopeFacts(
    await listCustomerFactsForCrmCustomer(params),
    params.businessId,
    contactIds,
  );
  return { facts, contactIds };
}

/**
 * M6 temporal read: facts that were true at a past instant, from the
 * invalidation history. Same access scope as the normal fact list.
 */
export async function listOwnerCustomerFactsAsOf(params: {
  businessId: string;
  userId: string;
  customerId: string;
  atUtc: Date;
}): Promise<{ facts: CustomerFact[]; contactIds: string[] }> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: false });
  const perContact = await Promise.all(
    contactIds.map((contactId) =>
      listCustomerFactsAsOf({
        businessId: params.businessId,
        contactId,
        atUtc: params.atUtc,
      }),
    ),
  );
  return {
    facts: inScopeFacts(perContact.flat(), params.businessId, contactIds),
    contactIds,
  };
}

function resolveContactId(
  contactIds: string[],
  requested?: string | null,
): string {
  if (contactIds.length === 0) {
    throw new ValidationError(
      "لا توجد جهة اتصال واتساب مرتبطة بهذا العميل، فلا يمكن حفظ ذاكرة له",
    );
  }
  if (requested) {
    const match = contactIds.find(
      (id) => id.toLowerCase() === requested.toLowerCase(),
    );
    if (!match) {
      throw new ValidationError("جهة الاتصال غير مرتبطة بهذا العميل");
    }
    return match;
  }
  if (contactIds.length > 1) {
    throw new ValidationError(
      "للعميل أكثر من جهة اتصال واتساب مرتبطة؛ حدد جهة الاتصال",
    );
  }
  return contactIds[0]!;
}

export async function addOwnerCustomerFact(params: {
  businessId: string;
  userId: string;
  customerId: string;
  contactId?: string | null;
  factType: CustomerFactType;
  value: string;
}): Promise<CustomerFact[]> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: true });
  const contactId = resolveContactId(contactIds, params.contactId);
  const screened = screenFactValue(params.value);
  if (!screened.ok) {
    throw new ValidationError(
      "لا يمكن حفظ هذه المعلومة في ذاكرة العميل (بيانات حساسة أو أرقام طويلة)",
    );
  }
  const activeFacts = await listActiveCustomerFacts({
    businessId: params.businessId,
    contactId,
  });
  const now = new Date();
  const actions = planFactOps({
    activeFacts,
    ops: [{
      op: "ADD",
      factType: params.factType,
      value: screened.value,
      confidence: 1,
    }],
    now,
  });
  await applyCustomerFactPlan({
    businessId: params.businessId,
    contactId,
    source: "OWNER_EDIT",
    sourceConversationId: null,
    actions,
    now,
  });
  return inScopeFacts(
    await listCustomerFactsForCrmCustomer({
      businessId: params.businessId,
      customerId: params.customerId,
      includeHistory: false,
    }),
    params.businessId,
    contactIds,
  );
}

async function findOwnedFact(params: {
  businessId: string;
  customerId: string;
  factId: string;
  contactIds: string[];
}): Promise<CustomerFact> {
  const facts = inScopeFacts(
    await listCustomerFactsForCrmCustomer({
      businessId: params.businessId,
      customerId: params.customerId,
      includeHistory: true,
    }),
    params.businessId,
    params.contactIds,
  );
  const fact = facts.find(
    (candidate) => candidate.id.toLowerCase() === params.factId.toLowerCase(),
  );
  if (!fact) throw new NotFoundError("حقيقة الذاكرة غير موجودة لهذا العميل");
  return fact;
}

export async function editOwnerCustomerFact(params: {
  businessId: string;
  userId: string;
  customerId: string;
  factId: string;
  value: string;
}): Promise<CustomerFact[]> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: true });
  const existing = await findOwnedFact({ ...params, contactIds });
  const screened = screenFactValue(params.value);
  if (!screened.ok) {
    throw new ValidationError(
      "لا يمكن حفظ هذه المعلومة في ذاكرة العميل (بيانات حساسة أو أرقام طويلة)",
    );
  }
  const activeFacts = await listActiveCustomerFacts({
    businessId: params.businessId,
    contactId: existing.contactId,
  });
  const now = new Date();
  const actions = planFactOps({
    activeFacts,
    ops: [{
      op: "UPDATE",
      factType: existing.factType,
      value: screened.value,
      targetFactId: existing.id,
      confidence: 1,
    }],
    now,
  });
  await applyCustomerFactPlan({
    businessId: params.businessId,
    contactId: existing.contactId,
    source: "OWNER_EDIT",
    sourceConversationId: null,
    actions,
    now,
  });
  return inScopeFacts(
    await listCustomerFactsForCrmCustomer({
      businessId: params.businessId,
      customerId: params.customerId,
      includeHistory: false,
    }),
    params.businessId,
    contactIds,
  );
}

export async function deleteOwnerCustomerFact(params: {
  businessId: string;
  userId: string;
  customerId: string;
  factId: string;
}): Promise<{ deleted: boolean }> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: true });
  const existing = await findOwnedFact({ ...params, contactIds });
  const deleted = await hardDeleteCustomerFact({
    businessId: params.businessId,
    contactId: existing.contactId,
    factId: existing.id,
  });
  return { deleted };
}

/**
 * Explicit "forget this customer": hard-delete all derived memory
 * (facts + extraction watermarks + conversation summaries) for every
 * WhatsApp contact linked to the CRM customer.
 */
export async function forgetOwnerCustomerMemory(params: {
  businessId: string;
  userId: string;
  customerId: string;
}): Promise<ForgetCustomerMemoryResult & { contacts: number }> {
  const { contactIds } = await assertCustomerAccess({ ...params, write: true });
  const totals: ForgetCustomerMemoryResult & { contacts: number } = {
    factsDeleted: 0,
    extractionStatesDeleted: 0,
    conversationMemoriesDeleted: 0,
    gapEventsDeleted: 0,
    contacts: contactIds.length,
  };
  for (const contactId of contactIds) {
    const result = await forgetCustomerMemory({
      businessId: params.businessId,
      contactId,
    });
    totals.factsDeleted += result.factsDeleted;
    totals.extractionStatesDeleted += result.extractionStatesDeleted;
    totals.conversationMemoriesDeleted += result.conversationMemoriesDeleted;
    totals.gapEventsDeleted += result.gapEventsDeleted;
  }
  return totals;
}

/** API serialization (ISO dates); kept out of route files per Next rules. */
export function serializeCustomerFact(fact: CustomerFact) {
  return {
    id: fact.id,
    contactId: fact.contactId,
    factType: fact.factType,
    value: fact.value,
    source: fact.source,
    sourceConversationId: fact.sourceConversationId,
    confidence: fact.confidence,
    validFromUtc: fact.validFromUtc.toISOString(),
    validToUtc: fact.validToUtc?.toISOString() ?? null,
    supersededById: fact.supersededById,
    createdAtUtc: fact.createdAtUtc.toISOString(),
  };
}
