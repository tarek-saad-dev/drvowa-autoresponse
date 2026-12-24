import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
describe("ctrl-ux: home, reliability, privacy, knowledge", () => {
  it("home defaults to today, not month", () => {
    const home = read("src/app/(app)/dashboard/page.tsx");
    expect(home).toContain('params.period === "month" ? "month"');
    expect(home).toContain(': "today";');
    expect(read("src/components/dashboard/pulse/pulse-overview.tsx")).not.toContain("Discover");
  });
  it("recent conversations never use a digit avatar or raw phone as the name", () => {
    const recent = read("src/components/dashboard/overview/recent-conversations.tsx");
    expect(recent).toContain('"عميل واتساب"');
    expect(recent).toContain("\\p{L}");
  });
  it("reliability speaks plain Arabic and resolves the coverage contradiction", () => {
    const page = read("src/app/(app)/dashboard/reliability/page.tsx");
    expect(page).not.toContain("Watchdog");
    expect(page).not.toContain("AI Jobs");
    expect(page).toContain("حادثة مفتوحة محتاجة متابعة");
  });
  it("privacy phone fields say opposite effects in visible labels", () => {
    expect(read("src/components/dashboard/settings-privacy-mode.tsx")).toContain("رقم عميل معتمد — يظهر في درڤو والموظف يرد عليه");
    expect(read("src/components/dashboard/settings-private-contacts.tsx")).toContain("أرقام مستثناة — تختفي ولا يترد عليها");
  });
  it("knowledge list comes first on mobile and long content expands", () => {
    const manager = read("src/components/dashboard/knowledge-manager.tsx");
    // List is order-1 on mobile (form order-2 below it); on desktop the
    // list leads and the form sticks beside it.
    expect(manager).toContain("order-1 min-w-0 lg:order-1");
    expect(manager).toContain('"order-2 "');
    expect(manager).toContain("عرض المعلومة كاملة");
    expect(manager).toContain("تعطيل المعلومة يعني الموظف مش هيستخدمها");
  });
});
