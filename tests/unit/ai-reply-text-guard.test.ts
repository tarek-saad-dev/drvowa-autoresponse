import { describe, expect, it } from "vitest";

import { stripMarkdownForWhatsApp } from "@/modules/ai/reply-text";
import {
  guardUnconfirmedClaims,
  BOOKING_HOLDING_REPLY,
  DISCOUNT_HOLDING_REPLY,
} from "@/modules/ai/reply-claim-guard";
import { buildSystemPrompt, sanitizeReplyText } from "@/modules/ai/provider";

describe("stripMarkdownForWhatsApp", () => {
  it("strips code fences leaked to customers, keeping inner Arabic text", () => {
    expect(stripMarkdownForWhatsApp("```\nأهلًا بيك، إزاي أقدر أساعدك؟\n```"))
      .toBe("أهلًا بيك، إزاي أقدر أساعدك؟");
    expect(stripMarkdownForWhatsApp("```text\nالسعر 350 جنيه\n```"))
      .toBe("السعر 350 جنيه");
    expect(stripMarkdownForWhatsApp("```\nمن غير قفلة")).toBe("من غير قفلة");
  });

  it("strips emphasis, headings, quotes and rules without touching Arabic", () => {
    expect(stripMarkdownForWhatsApp("## **عرض اليوم**\n> خصم ~~50%~~ على *القص*"))
      .toBe("عرض اليوم\nخصم 50% على القص");
    expect(stripMarkdownForWhatsApp("***مهم*** و __جدًا__ و _خفيف_"))
      .toBe("مهم و جدًا و خفيف");
    expect(stripMarkdownForWhatsApp("أولًا\n---\nثانيًا")).toBe("أولًا\nثانيًا");
  });

  it("keeps links, bare URLs, numbers, prices and phones intact", () => {
    expect(stripMarkdownForWhatsApp("احجز من [رابط الحجز](https://example.com/book_now)"))
      .toBe("احجز من رابط الحجز https://example.com/book_now");
    expect(stripMarkdownForWhatsApp("شوف https://example.com/a_b_c?x=1_2 وبعدين كلمنا"))
      .toBe("شوف https://example.com/a_b_c?x=1_2 وبعدين كلمنا");
    expect(stripMarkdownForWhatsApp("السعر **1,250.50 جنيه** والتواصل +20 100 123 4567"))
      .toBe("السعر 1,250.50 جنيه والتواصل +20 100 123 4567");
  });

  it("normalizes lists, tables and inline code", () => {
    expect(stripMarkdownForWhatsApp("- قص\n- صبغة\n1. أول خطوة\n2. تاني خطوة"))
      .toBe("• قص\n• صبغة\n1. أول خطوة\n2. تاني خطوة");
    expect(stripMarkdownForWhatsApp("| الخدمة | السعر |\n|---|---|\n| قص | 350 |"))
      .toBe("الخدمة - السعر\nقص - 350");
    expect(stripMarkdownForWhatsApp("كود الحجز `BK-AB12` محفوظ"))
      .toBe("كود الحجز BK-AB12 محفوظ");
  });

  it("does not eat snake_case or math", () => {
    expect(stripMarkdownForWhatsApp("المتغير snake_case وقيمته 2 * 3 = 6"))
      .toBe("المتغير snake_case وقيمته 2 * 3 = 6");
  });

  it("sanitizeReplyText applies the same strip", () => {
    expect(sanitizeReplyText("**أهلًا** ```بيك```")).toBe("أهلًا بيك");
  });
});

describe("guardUnconfirmedClaims", () => {
  it("blocks unconfirmed booking confirmations", () => {
    for (const text of [
      "تمام، تم تأكيد حجزك يوم الخميس الساعة 5",
      "حجزك مؤكد يا فندم",
      "حجزت لك موعد بكرة",
      "Your booking is confirmed for tomorrow",
    ]) {
      const result = guardUnconfirmedClaims(text);
      expect(result.blocked).toContain("BOOKING_CONFIRMATION");
      expect(result.text).toBe(BOOKING_HOLDING_REPLY);
    }
  });

  it("blocks unconfirmed discount grants", () => {
    for (const text of [
      "تم تطبيق الخصم على حسابك",
      "هتاخد خصم 50% على أول زيارة",
      "I've applied a discount for you",
    ]) {
      const result = guardUnconfirmedClaims(text);
      expect(result.blocked).toContain("DISCOUNT_GRANT");
      expect(result.text).toBe(DISCOUNT_HOLDING_REPLY);
    }
  });

  it("allows offer information, questions and negated safe wording", () => {
    for (const text of [
      "فيه خصم 50% لأول زيارة في فرع كامب سيزار",
      "تحب أراجع لك المواعيد المتاحة يوم الخميس؟",
      "لسه الحجز مش مؤكد، الاستقبال هيأكد لك",
      "حجزك الحالي يوم الخميس الساعة 5، تحب تعدله؟",
      "الخصم المتاح حاليًا 20% على الصبغة",
    ]) {
      expect(guardUnconfirmedClaims(text).blocked).toEqual([]);
      expect(guardUnconfirmedClaims(text).text).toBe(text);
    }
  });

  it("allows claims verified by a successful ERP write", () => {
    const text = "تم تأكيد حجزك";
    expect(guardUnconfirmedClaims(text, { booking: true }).blocked).toEqual([]);
    expect(guardUnconfirmedClaims(text, { booking: true }).text).toBe(text);
  });

  it("blocks both claims together", () => {
    const result = guardUnconfirmedClaims("تم تأكيد حجزك وتم تطبيق الخصم");
    expect(result.blocked).toEqual(["BOOKING_CONFIRMATION", "DISCOUNT_GRANT"]);
  });
});

describe("system prompt strict confirmation rule", () => {
  it("forbids booking/discount confirmation without a verified ERP write", () => {
    const prompt = buildSystemPrompt({
      name: "نورا",
      roleTitle: "موظفة استقبال",
      language: "ar",
      dialect: "egyptian",
      tone: "ودود",
      instructions: "",
    });
    expect(prompt).toMatch(/STRICT: Never confirm a booking/);
    expect(prompt).toMatch(/never grant or apply a discount/);
    expect(prompt).toMatch(/VERIFIED ERP WRITE/);
    expect(prompt).toMatch(/Plain text only: no markdown/);
  });
});
