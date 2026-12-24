import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { outboundEvidenceHint } from "@/components/dashboard/inbox-panel";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("ctrl-ux: nav, inbox, customers, employee", () => {
  it("mobile nav marks exactly one active destination, with no inbox fill", () => {
    const nav = read("src/components/dashboard/mobile-nav.tsx");
    expect(nav).not.toContain("isInbox");
    expect(nav).toContain('active ? "bg-primary shadow-[0_0_10px_var(--primary)]" : "bg-transparent"');
    expect(nav).toContain('aria-current={active ?');
    expect(nav).not.toContain("bg-primary/10");
  });

  it("inbox warns on mobile too that a manual reply stops the AI", () => {
    const inbox = read("src/components/dashboard/inbox-panel.tsx");
    expect(inbox).toContain("أول رد يدوي منك هيوقفه في المحادثة دي");
    expect(inbox).not.toContain("hidden max-w-[940px] text-[11px]");
    expect(inbox).toContain("اكتب رسالة عشان زر الإرسال يشتغل");
  });

  it("inbox back chevron points right in RTL and sender is distinguished", () => {
    const inbox = read("src/components/dashboard/inbox-panel.tsx");
    expect(inbox).toContain('back: <><path d="m9 18 6-6-6-6" /></>');
    expect(inbox).toContain('"الموظف الذكي"');
    expect(inbox).toContain('"من واتساب"');
  });

  it("unconfirmed delivery explains the next step instead of inviting a resend", () => {
    expect(outboundEvidenceHint("UNCONFIRMED")).toContain("قبل ما تبعتها تاني");
    expect(outboundEvidenceHint("DELIVERED")).toContain("أكّد تسليم");
  });

  it("customers: filters folded, empty state does not blame the owner", () => {
    const panel = read("src/components/dashboard/crm/customers-panel.tsx");
    expect(panel).toContain("فلاتر وفرز");
    expect(panel).toContain("لسه مفيش عملاء محفوظين هنا");
    expect(panel).toContain("محادثات واتساب موجودة في «المحادثات»");
    expect(panel).not.toContain(">CRM</p>");
  });

  it("employee: save reason written, switch/stop consequences confirmed, preview labelled", () => {
    const studio = read("src/components/dashboard/employee-studio.tsx");
    expect(studio).toContain("اكتب اسم الشخصية عشان تقدر تحفظ");
    expect(studio).toContain("مفيش تغييرات جديدة للحفظ");
    expect(studio).toContain("تبديل الشخصية النشطة هيغيّر أسلوب ردود الموظف");
    expect(studio).toContain("معاينة شكل فقط — مش اختبار حي");
  });

  it("filter labels are honest and logout is not duplicated", () => {
    const inbox = read("src/components/dashboard/inbox-panel.tsx");
    expect(inbox).toContain('label: "النشطة"');
    expect(inbox).not.toContain("counts.followUp ?? 0");
    const account = read("src/components/dashboard/settings-account-section.tsx");
    expect(account).not.toContain("LogoutButton");
    const review = read("src/components/dashboard/pulse/review-center.tsx");
    expect(review).toContain("بغض النظر عن الفترة — شوفها في المحادثات");
  });

  it("disabled buttons are unmistakably muted in the design system", () => {
    const button = read("src/components/ui/button.tsx");
    expect(button).toContain("disabled:bg-surface");
    expect(button).toContain("disabled:text-muted-foreground");
  });
});
