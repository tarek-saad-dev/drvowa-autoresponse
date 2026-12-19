import {describe,expect,it} from "vitest";
import {resolveControlledLiveTestPilot,unlimitedPilotEntitlement} from "@/modules/channels/live-test-pilot-policy";
const env={DRVO_LIVE_TEST_CONTROLLED_PILOT:"true",DRVO_LIVE_TEST_TRANSPORT_PILOT:"true",DRVO_LIVE_TEST_AI_PILOT:"true",
 DRVO_LIVE_TEST_REPLY_PILOT:"true",DRVO_LIVE_TEST_PILOT_BUSINESS_ID:"business-a",DRVO_LIVE_TEST_DIAGNOSTIC_ACCOUNT_KEY:"test-account"};
describe("controlled pilot gates",()=>{
 it("defaults to unavailable and only permits an explicitly allowlisted business",()=>{
  expect(resolveControlledLiveTestPilot({},"business-a")).toBeNull();
  expect(resolveControlledLiveTestPilot(env,"business-a")).toBe("test-account");
  expect(resolveControlledLiveTestPilot(env,"business-b")).toBeNull();
 });
 it("requires every deployment safety gate",()=>{
  for(const key of ["DRVO_LIVE_TEST_CONTROLLED_PILOT","DRVO_LIVE_TEST_TRANSPORT_PILOT","DRVO_LIVE_TEST_AI_PILOT","DRVO_LIVE_TEST_REPLY_PILOT","DRVO_LIVE_TEST_DIAGNOSTIC_ACCOUNT_KEY"])
   expect(resolveControlledLiveTestPilot({...env,[key]:undefined},"business-a")).toBeNull();
 });
 it("does not bypass finite plan entitlements or consume paid add-ons",()=>{
  expect(unlimitedPilotEntitlement({canAct:true,plan:{monthlyAiReplies:null,monthlyWhatsAppOutbound:null}})).toBe(true);
  expect(unlimitedPilotEntitlement({canAct:false,plan:{monthlyAiReplies:null,monthlyWhatsAppOutbound:null}})).toBe(false);
  expect(unlimitedPilotEntitlement({canAct:true,plan:{monthlyAiReplies:100,monthlyWhatsAppOutbound:null}})).toBe(false);
  expect(unlimitedPilotEntitlement({canAct:true,plan:{monthlyAiReplies:null,monthlyWhatsAppOutbound:100}})).toBe(false);
  expect(unlimitedPilotEntitlement({canAct:true,plan:null})).toBe(false);
 });
});
