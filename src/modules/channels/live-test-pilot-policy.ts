/** Pilot is explicit and single-tenant. No browser-provided destination or account key. */
export function resolveControlledLiveTestPilot(env:Record<string,string|undefined>,businessId:string):string|null{
  if(env.DRVO_LIVE_TEST_CONTROLLED_PILOT!=="true"||env.DRVO_LIVE_TEST_TRANSPORT_PILOT!=="true"
    ||env.DRVO_LIVE_TEST_AI_PILOT!=="true"||env.DRVO_LIVE_TEST_REPLY_PILOT!=="true")return null;
  const allowed=env.DRVO_LIVE_TEST_PILOT_BUSINESS_ID?.trim().toLowerCase();
  const account=env.DRVO_LIVE_TEST_DIAGNOSTIC_ACCOUNT_KEY?.trim();
  return allowed && businessId.toLowerCase()===allowed && account && account.length<=64 ? account : null;
}
export function unlimitedPilotEntitlement(input:{canAct:boolean;plan:{monthlyAiReplies:number|null;monthlyWhatsAppOutbound:number|null}|null}):boolean{
  return input.canAct&&!!input.plan&&input.plan.monthlyAiReplies===null&&input.plan.monthlyWhatsAppOutbound===null;
}
