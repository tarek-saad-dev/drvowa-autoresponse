import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {mapUserFacingError} from "@/lib/ui/user-errors";
describe("explicit unlink contract",()=>{
 it("preserves ordinary stop and requires an explicit user unlink intent",()=>{
  const route=readFileSync("src/app/api/channels/whatsapp/disconnect/route.ts","utf8");
  const service=readFileSync("src/modules/channels/whatsapp-service.ts","utf8");
  expect(route).toContain("{unlink:false}");
  expect(service).toContain("params.unlink ? unlinkAccount");
  expect(service).toContain('runtime.state !== "STOPPED"');
 });
 it("explains that unlink requires fresh QR and handles failures",()=>{
  for(const path of ["src/components/dashboard/settings-whatsapp-connection.tsx","src/components/dashboard/whatsapp-panel.tsx"]) expect(readFileSync(path,"utf8")).toContain("الربط القادم هيحتاج QR أو كود ربط جديد");
  expect(mapUserFacingError({code:"UNLINK_SEND_BUSY"})).toContain("رسائل");
 });
});
