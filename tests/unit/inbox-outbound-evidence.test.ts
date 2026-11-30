import {describe,it,expect} from "vitest";
import {outboundEvidenceLabel} from "@/components/dashboard/inbox-panel";
describe("outbound delivery display",()=>{
 it("does not claim delivery merely from a saved outgoing message",()=>{
  expect(outboundEvidenceLabel(undefined)).toBe("التسليم غير مؤكد");
  expect(outboundEvidenceLabel("UNCONFIRMED")).toBe("لم يتأكد التسليم بعد");
  expect(outboundEvidenceLabel("DELIVERED")).toBe("تم التسليم");
 });
});
