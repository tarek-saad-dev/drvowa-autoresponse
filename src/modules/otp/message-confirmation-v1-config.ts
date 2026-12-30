/** Canonical V1 scope syntax shared by actual service and fixed read-only runtime evidence. */
export type V1ScopeConfig={businessId:string;integrationId:string;channelConnectionId:string;destinationPhone:string};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function v1FlagEnabled(env:Record<string,string|undefined>):boolean{
 return env.CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED==="true";
}
export function parseV1ScopeConfig(env:Record<string,string|undefined>):V1ScopeConfig|null {
 const businessId=env.CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID?.trim();
 const integrationId=env.CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID?.trim();
 const channelConnectionId=env.CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID?.trim();
 const destinationPhone=env.CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE?.trim();
 if(!businessId||!UUID.test(businessId)||!integrationId||!UUID.test(integrationId)||
  !channelConnectionId||!UUID.test(channelConnectionId)||!destinationPhone||!/^[1-9]\d{7,14}$/.test(destinationPhone))return null;
 return {businessId,integrationId,channelConnectionId,destinationPhone};
}
/** Does not return any configured ID, number or raw environment value. Scope
 * completeness is syntax only, not evidence of a live receiving channel. */
export function readV1RuntimeConfigBits(env:Record<string,string|undefined>){
 return {v1FlagEnabled:v1FlagEnabled(env),requiredScopeConfigComplete:parseV1ScopeConfig(env)!==null};
}
