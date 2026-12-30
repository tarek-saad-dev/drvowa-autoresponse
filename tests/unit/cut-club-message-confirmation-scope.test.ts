import { describe, expect, it, vi, beforeEach } from "vitest";
// Historical V1 isolated fixture only: runtime gate remains literal OFF.
vi.mock("@/modules/otp/message-confirmation-v1-admission",()=>({isMessageConfirmationV1Available:()=>true}));
import { messageConfirmationConfig, isPinnedConfirmationIntegration } from "@/modules/otp/message-confirmation-service";

const business="302a9764-0d3f-46c0-9a85-03ab2ecefdb2";
const integration="c35bce0c-78b8-4308-9017-c1cdb49745a4";
const channel="dcff5cec-ff58-4a6a-8b3b-871ea4187dfa";
const env={CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"true",CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID:business,CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID:integration,CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID:channel,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"201012345678"};
describe("explicit per-business message confirmation scope",()=>{
  it("defaults OFF, requires every separate pin, never accepts a global flag alone",()=>{
    expect(messageConfirmationConfig({})).toBeNull();
    expect(messageConfirmationConfig({CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"true"})).toBeNull();
    expect(messageConfirmationConfig({...env,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"https://bad.invalid"})).toBeNull();
    expect(messageConfirmationConfig(env)).toMatchObject({businessId:business,integrationId:integration,channelConnectionId:channel,destinationPhone:"201012345678"});
  });
  it("only permits the configured active DRVO ERP integration",()=>{
    const config=messageConfirmationConfig(env)!;
    expect(isPinnedConfirmationIntegration(config,{businessId:business,integrationId:integration,type:"DRVO_ERP",status:"ACTIVE"})).toBe(true);
    for(const modified of [
      {businessId:"other",integrationId:integration,type:"DRVO_ERP",status:"ACTIVE"},
      {businessId:business,integrationId:"other",type:"DRVO_ERP",status:"ACTIVE"},
      {businessId:business,integrationId:integration,type:"PLATFORM_SIGNUP_OTP",status:"ACTIVE"},
      {businessId:business,integrationId:integration,type:"DRVO_ERP",status:"INACTIVE"},
    ])expect(isPinnedConfirmationIntegration(config,modified)).toBe(false);
  });
});
