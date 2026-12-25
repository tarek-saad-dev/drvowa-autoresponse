import { describe, expect, it } from "vitest";

import {
  enforceCustomerToolCallPolicy,
  extractPhonesFromText,
  filterCustomerBotTools,
  isCustomerBotToolAllowed,
  messageReferencesOtherPhone,
  normalizePhoneDigits,
  phonesMatch,
  UNAUTHORIZED_OTHER_PHONE_REPLY,
  UNVERIFIED_CALLER_PHONE_REPLY,
} from "@/modules/integrations/customer-tool-policy";

describe("customer-tool-policy", () => {
  it("blocks CRM sync tools from customer bots even when audience is omitted", () => {
    const manifestTools = [
      { name: "customer.list_changes", mode: "READ" as const, approval: "AUTO" as const, description: "crm" },
      { name: "invoice.list_changes", mode: "READ" as const, approval: "AUTO" as const, description: "crm" },
      { name: "catalog.list_services", mode: "READ" as const, approval: "AUTO" as const, description: "crm" },
      { name: "booking.get_upcoming", mode: "READ" as const, approval: "AUTO" as const, description: "booking" },
      { name: "booking.get_availability", mode: "READ" as const, approval: "AUTO" as const, audience: "CUSTOMER_BOT" as const, description: "avail" },
      { name: "booking.get_by_code", mode: "READ" as const, approval: "AUTO" as const, audience: "INTERNAL" as const, description: "internal override" },
    ];

    const allowed = filterCustomerBotTools(manifestTools, { mode: "READ", approval: "AUTO" });
    expect(allowed.map((t) => t.name)).toEqual([
      "booking.get_upcoming",
      "booking.get_availability",
    ]);
    expect(isCustomerBotToolAllowed({ name: "customer.list_changes" })).toBe(false);
    expect(isCustomerBotToolAllowed({ name: "invoice.list_changes", audience: "CRM_SYNC" })).toBe(false);
  });

  it("normalizes Egyptian local, international, and Arabic-Indic phone digits", () => {
    expect(normalizePhoneDigits("0100-123-4567")).toBe("201001234567");
    expect(normalizePhoneDigits("+20 100 123 4567")).toBe("201001234567");
    expect(normalizePhoneDigits("٠١٠٠١٢٣٤٥٦٧")).toBe("201001234567");
    expect(phonesMatch("01001234567", "201001234567")).toBe(true);
    expect(phonesMatch("01001234567", "01009999999")).toBe(false);
  });

  it("detects other phone numbers in messages without false positives on dates", () => {
    expect(extractPhonesFromText("عايز أنقل حجزي ليوم 2026-10-28 الساعة 14:30")).toEqual([]);
    expect(messageReferencesOtherPhone("عايز أراجع حجز رقم 01009999999", "201001234567")).toBe(true);
    expect(messageReferencesOtherPhone("رقمي ٠١٠٠١٢٣٤٥٦٧ عايز أراجع حجزي", "201001234567")).toBe(false);
    expect(messageReferencesOtherPhone("عايز أراجع حجز رقم ٠١١١٢٢٢٣٣٣٤", "201001234567")).toBe(true);
  });

  it("rejects phone-scoped lookup when caller phone is unverified (e.g. unresolved @lid)", () => {
    const res = enforceCustomerToolCallPolicy({
      tool: { name: "booking.get_upcoming", audience: "CUSTOMER_BOT" },
      input: { phone: "01009999999" },
      verifiedCallerPhone: null,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("CALLER_PHONE_UNVERIFIED");
      expect(res.replyText).toBe(UNVERIFIED_CALLER_PHONE_REPLY);
    }
  });

  it("rejects lookup or mutation for another phone with UNAUTHORIZED_OTHER_PHONE", () => {
    const res = enforceCustomerToolCallPolicy({
      tool: { name: "booking.get_by_code", audience: "CUSTOMER_BOT" },
      input: { code: "BK-ABCD2", phone: "01009999999" },
      verifiedCallerPhone: "201001234567",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("UNAUTHORIZED_OTHER_PHONE");
      expect(res.replyText).toBe(UNAUTHORIZED_OTHER_PHONE_REPLY);
    }
  });

  it("binds booking.create to the verified caller phone and records guest name in notes", () => {
    const res = enforceCustomerToolCallPolicy({
      tool: { name: "booking.create", audience: "CUSTOMER_BOT" },
      input: {
        branchCode: "GLEEM",
        date: "2026-10-28",
        time: "18:00",
        customer: { name: "أحمد صاحبي", phone: "01009999999" },
      },
      verifiedCallerPhone: "201001234567",
      verifiedCallerName: "طارق سعد",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.sanitizedInput.customer).toEqual({
        name: "طارق سعد",
        phone: "201001234567",
      });
      expect(res.sanitizedInput.notes).toBe("حجز لصالح: أحمد صاحبي");
    }
  });
});
