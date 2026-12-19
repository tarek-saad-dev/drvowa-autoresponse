import { describe, expect, it } from "vitest";
import { normalizeLiveTestPhone } from "@/modules/channels/live-test-phone";
describe("diagnostic phone normalization", () => {
  it.each(["01012345678", "+20 101 234 5678", "00201012345678", "٠١٠١٢٣٤٥٦٧٨"])(
    "normalizes %s", input => expect(normalizeLiveTestPhone(input)).toBe("+201012345678"),
  );
  it.each(["", "123", "010123456789", "+201912345678", "+0123456789", "+201012345678@s.whatsapp.net", "+201012345678 ext 2", "++201012345678"])(
    "rejects %s", input => expect(normalizeLiveTestPhone(input)).toBeNull(),
  );
  it("accepts explicit international format", () => {
    expect(normalizeLiveTestPhone("+44 7700 900123")).toBe("+447700900123");
  });
});
