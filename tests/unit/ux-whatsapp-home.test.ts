import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("ctrl-ux: WhatsApp status is always visible and safe", () => {
  const strip = read("src/components/dashboard/overview/connection-health-strip.tsx");
  const card = read("src/components/dashboard/settings-whatsapp-connection.tsx");

  it("home strip never hides healthy/unverified WhatsApp state", () => {
    expect(strip).not.toContain("if (!needsAttention) return null");
    expect(strip).toContain("واتساب متصل");
    expect(strip).toContain("حالة واتساب غير مؤكدة");
    expect(strip).toContain("الرقم المربوط");
    expect(strip).toContain("maskedPhone");
    expect(strip).toContain("إدارة الربط");
  });

  it("home strip fails closed: a failed probe clears the old green state", () => {
    expect(strip).toContain("maskedPhone: null");
    expect(strip).toContain("never keep an old green");
  });

  it("settings card: test is the primary action when connected, number always labelled", () => {
    expect(card).toContain("اختبار الاتصال");
    expect(card).toContain("الرقم المربوط:");
    expect(card).not.toContain("maskedPhone && ready");
  });

  it("disconnect lives in a separated danger zone with plain-language effect", () => {
    expect(card).toContain("فصل واتساب يوقف الرد التلقائي فورًا");
    expect(card).toContain("المحادثات المحفوظة هتفضل موجودة");
  });

  it("no re-pair is offered while connected (would shake a live session)", () => {
    const readyBlock = card.slice(card.indexOf("!loading && ready"), card.indexOf("!loading && !hasError"));
    expect(readyBlock).toContain("testConnection");
    expect(readyBlock).not.toContain("connect()");
  });
});
