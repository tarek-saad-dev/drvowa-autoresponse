import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WhatsAppPairingMethods } from "@/components/dashboard/whatsapp-pairing-methods";
import { normalizePairingPhone } from "@/modules/channels/pairing-phone";

describe("phone pairing", () => {
  it("normalizes international numbers and rejects ambiguous local ones", () => {
    expect(normalizePairingPhone("+20 (10) 1234-5678")).toBe("201012345678");
    expect(normalizePairingPhone("01012345678")).toBeNull();
    expect(normalizePairingPhone("+20oops")).toBeNull();
    expect(normalizePairingPhone("123")).toBeNull();
  });
  it("keeps the QR flow and exposes the alternative method", () => {
    const html = renderToStaticMarkup(<WhatsAppPairingMethods><p>QR preview</p></WhatsAppPairingMethods>);
    expect(html).toContain("QR preview");
    expect(html).toContain("الربط برقم الهاتف");
    expect(html).toContain('aria-pressed="true"');
  });
});
