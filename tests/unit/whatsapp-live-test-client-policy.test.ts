import {describe,it,expect} from "vitest";
import {parseLiveTestClientView,shouldOfferAfterPairing,shouldPollLiveTest} from "@/modules/channels/live-test-client-policy";
const v={attemptId:"12345678-1234-1234-1234-123456789012",state:"running",outbound:"waiting",inbound:"waiting",aiReply:"waiting",startedAt:"2026-12-07T10:00:00Z",expiresAt:"2026-12-07T10:01:30Z",reply:null};
describe("live test customer UI",()=>{
 it("offers after pairing but not on initial ready or background reconnect",()=>{
  expect(shouldOfferAfterPairing("QR_REQUIRED","READY")).toBe(true);
  expect(shouldOfferAfterPairing("CONNECTING","READY")).toBe(true);
  expect(shouldOfferAfterPairing(null,"READY")).toBe(false);
  expect(shouldOfferAfterPairing("DISCONNECTED","READY")).toBe(false);
  expect(shouldOfferAfterPairing("READY","READY")).toBe(false);
 });
 it("polls only when open, visible, ready and within the deadline",()=>{
  const p={open:true,visible:true,ready:true,paused:false,state:"running",now:100,deadline:200};
  expect(shouldPollLiveTest(p)).toBe(true);
  for(const c of [{open:false},{visible:false},{ready:false},{paused:true},{state:"verified"},{now:200}])expect(shouldPollLiveTest({...p,...c})).toBe(false);
 });
 it("never accepts incomplete or malformed success",()=>{
  expect(parseLiveTestClientView(v)).not.toBeNull();
  expect(parseLiveTestClientView({...v,state:"verified"})).toBeNull();
  expect(parseLiveTestClientView({...v,attemptId:"secret"})).toBeNull();
  expect(parseLiveTestClientView({...v,expiresAt:"bad"})).toBeNull();
  expect(parseLiveTestClientView({...v,state:"verified",outbound:"verified",inbound:"verified",aiReply:"verified",reply:"reply"})).not.toBeNull();
 });
});
