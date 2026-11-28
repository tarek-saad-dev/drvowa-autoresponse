import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {mapUserFacingError} from "@/lib/ui/user-errors";
describe("WhatsApp reconnect feedback",()=>{
 it("uses safe actionable messages for start errors",()=>{
  for(const code of ["RUNTIME_TIMEOUT","WHATSAPP_SESSION_CONFLICT","WORKER_STOP_PENDING","WHATSAPP_START_FAILED","RUNTIME_UNAVAILABLE"]) {
   expect(mapUserFacingError({code,error:"secret raw diagnostic"})).not.toContain("secret raw diagnostic");
   expect(mapUserFacingError({code})).not.toBe("تعذر إتمام العملية. حاول مرة أخرى.");
  }
 });
 it("gives runtime enough time to recycle a worker and retains polling after start",()=>{
  const runtime=readFileSync("src/modules/channels/runtime-client.ts","utf8");
  expect(runtime.slice(runtime.indexOf("export async function startAccount"),runtime.indexOf("export async function stopAccount"))).toContain("timeoutMs: 45_000");
  for(const path of ["src/components/dashboard/settings-whatsapp-connection.tsx","src/components/dashboard/whatsapp-panel.tsx"]) {
   const source=readFileSync(path,"utf8");
   expect(source).toContain("if (busy || pairingActive) return;");
   expect(source).toContain("if (busy) return;");
  }
 });
});
