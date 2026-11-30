import { describe,it,expect } from "vitest";
import { pairingNeedsWait,pairingWaitDeadline,PAIRING_WAIT_MS } from "@/modules/channels/pairing-wait";
describe("bounded pairing wait",()=>{
 it("starts a deadline even on pre-existing startup or QR state without a code",()=>{
  for(const state of ["STARTING","CONNECTING","QR_REQUIRED"]) expect(pairingNeedsWait(state,false,false)).toBe(true);
  expect(pairingWaitDeadline(0,true,100)).toBe(100+PAIRING_WAIT_MS);
  expect(pairingWaitDeadline(123,true,200)).toBe(123);
 });
 it("resets when ready or QR appears, and tracks explicit disconnected retry",()=>{
  expect(pairingNeedsWait("READY",false,true)).toBe(false);
  expect(pairingNeedsWait("QR_REQUIRED",true,true)).toBe(false);
  expect(pairingNeedsWait("DISCONNECTED",false,true)).toBe(true);
  expect(pairingWaitDeadline(123,false,200)).toBe(0);
 });
});
