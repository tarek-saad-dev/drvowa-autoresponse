import {describe,expect,it} from "vitest";
import {parseV1ScopeConfig,readV1RuntimeConfigBits,v1FlagEnabled} from "@/modules/otp/message-confirmation-v1-config";
import {messageConfirmationConfig} from "@/modules/otp/message-confirmation-service";
const valid={CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"true",CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID:"11111111-1111-4111-8111-111111111111",
 CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID:"22222222-2222-4222-8222-222222222222",
 CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID:"33333333-3333-4333-8333-333333333333",CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"201011111111"};
describe("canonical running V1 config parser parity",()=>{
 it("matches actual service admission semantics before separate hard OFF change",()=>{
  for(const env of [{},valid,{...valid,CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"false"},{...valid,CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:" TRUE "},
   {...valid,CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID:"wrong"},{...valid,CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID:""},
   {...valid,CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID:undefined},{...valid,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"+201011111111"},
   {...valid,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"201011***111"},{...valid,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:" 201011111111 "}]){
   expect(messageConfirmationConfig(env)).toEqual(v1FlagEnabled(env)?parseV1ScopeConfig(env):null);
  }
 });
 it("scope syntax is reported independently of flag; only booleans exposed",()=>{
  expect(readV1RuntimeConfigBits(valid)).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true});
  expect(readV1RuntimeConfigBits({...valid,CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"false"})).toEqual({v1FlagEnabled:false,requiredScopeConfigComplete:true});
  expect(readV1RuntimeConfigBits({...valid,CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"masked"})).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:false});
 });
});
