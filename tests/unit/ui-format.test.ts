import { describe, expect, it } from "vitest";

import { AR_LOCALE, contactDisplay, countWithUnit, formatCount, maskPhone } from "@/lib/ui/format";

describe("ui number formatting (western digits in Arabic UI)", () => {
  it("formats counts with western digits and grouping", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(5)).toBe("5");
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  it("never emits eastern Arabic digits", () => {
    for (const value of [0, 5, 27, 145, 1000, 987654]) {
      expect(formatCount(value)).not.toMatch(/[٠-٩]/);
    }
  });

  it("keeps a real space between the number and its Arabic unit", () => {
    expect(countWithUnit(5, "محادثة")).toBe("5 محادثة");
    expect(countWithUnit(27, "معلومة نشطة")).toBe("27 معلومة نشطة");
  });

  it("locale keeps Arabic month names with western digits", () => {
    const formatted = new Date("2026-12-23T12:00:00Z").toLocaleDateString(
      AR_LOCALE,
      { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Cairo" },
    );
    expect(formatted).toContain("23");
    expect(formatted).toContain("2026");
    expect(formatted).not.toMatch(/[٠-٩]/);
  });

  it("masks phones and never uses a raw number as a contact title", () => {
    expect(maskPhone("+201012345689")).toBe("+20 ••• ••689");
    expect(maskPhone(null)).toBeNull();
    expect(contactDisplay("أحمد", "+201012345689")).toEqual({
      title: "أحمد", maskedPhone: "+20 ••• ••689", hasName: true,
    });
    expect(contactDisplay("  ", "+201012345689").title).toBe("عميل");
    expect(contactDisplay(null, null)).toEqual({
      title: "عميل", maskedPhone: null, hasName: false,
    });
  });
});
