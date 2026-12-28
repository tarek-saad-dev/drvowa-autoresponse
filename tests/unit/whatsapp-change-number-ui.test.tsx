import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { WhatsAppChangeNumber } from "@/components/dashboard/whatsapp-change-number";

function render(pairingInProgress = false) {
  return renderToStaticMarkup(
    <WhatsAppChangeNumber
      currentMaskedPhone="+20 10*** **899"
      pairingInProgress={pairingInProgress}
      qrNode={<p>QR</p>}
      onStarted={() => {}}
      onClose={() => {}}
    />,
  );
}

describe("WhatsApp change-number UI", () => {
  it("shows consequence, explicit confirmation and cancel before executing", () => {
    const markup = render();
    expect(markup).toContain("اربط رقم واتساب مختلف");
    expect(markup).toContain("+20 10*** **899");
    expect(markup).toContain("جلسة الرقم الحالي هتتفك وتتطهّر");
    expect(markup).toContain("المحادثات والمعرفة والموظف هيبقوا زي ما هم");
    expect(markup).toContain("الرد التلقائي هيقف");
    expect(markup).toContain("تأكيد تغيير الرقم");
    expect(markup).toContain("إلغاء");
    expect(markup).toContain("لمالك النشاط فقط");
    // Confirm stays disabled until a valid number + explicit confirmation.
    expect(markup).toContain("disabled");
  });

  it("during an in-progress pairing, cancellation must be explicit", () => {
    const markup = render(true);
    expect(markup).toContain("ألغي الربط الجاري حاليًا");
  });

  it("the settings scene offers change-number beside retry in every state", () => {
    const scene = readFileSync(
      "src/components/dashboard/settings-whatsapp-connection.tsx",
      "utf8",
    );
    expect(scene).toContain("تغيير الرقم");
    expect(scene).toContain("إعادة محاولة الربط");
    expect(scene).toContain("التراجع: إعادة ربط الرقم القديم");
    expect(scene).toContain("WhatsAppChangeNumber");
  });
});
