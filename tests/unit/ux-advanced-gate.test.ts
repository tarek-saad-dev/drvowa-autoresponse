import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("ctrl-ux: developer tools behind an advanced gate", () => {
  it("gate is collapsed by default with a plain-language warning", () => {
    const gate = read("src/components/ui/advanced-section.tsx");
    expect(gate).toContain("<details");
    expect(gate).not.toContain("<details open");
    expect(gate).toContain("متقدم — أدوات المطور");
    expect(gate).toContain("لو مش متأكد، سيبه مقفول");
  });

  it("integrations: quick pairing stays primary, token/capabilities/OTP are gated", () => {
    const manager = read("src/components/dashboard/integration-manager.tsx");
    const page = read("src/app/(app)/dashboard/integrations/page.tsx");
    expect(manager.indexOf("إنشاء كود ربط")).toBeLessThan(manager.indexOf("<AdvancedSection"));
    expect(manager.indexOf("<AdvancedSection")).toBeLessThan(manager.indexOf("ERP Access Token"));
    expect(manager.indexOf("<AdvancedSection")).toBeLessThan(manager.indexOf("Capabilities"));
    expect(manager).toContain("حالة الربط الحالية");
    expect(page).toContain("<AdvancedSection");
    expect(page.indexOf("<AdvancedSection")).toBeLessThan(page.indexOf("<SignupOtpKeyPanel"));
    expect(page).not.toContain("Events من الـ ERP");
  });

  it("settings: JSON snapshot is gated with a replace-data warning", () => {
    const page = read("src/app/(app)/dashboard/settings/page.tsx");
    expect(page.indexOf("<AdvancedSection")).toBeLessThan(page.indexOf("<WorkspaceSnapshotSettings"));
    expect(page).toContain("ممكن يستبدل بيانات حالية");
  });
});
