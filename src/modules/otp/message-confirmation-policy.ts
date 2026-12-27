/** Draft isolated policy; not connected to authentication. */
export type ConfirmationChannel = {businessId:string;channelConnectionId:string;accountKey:string};
export type ConfirmationInbound = {accountKey:string;provider:string;providerMessageId:string;externalContactKey:string;sourceRemoteJid?:string;sourceIsBroadcast?:boolean;fromMe:boolean;isGroup:boolean;upsertType:string;messageTimestamp?:string|number|null;receivedAt?:string|number|null;content?:unknown};
export type ConfirmationEvidence=ConfirmationChannel & {phoneNormalized:string;referenceDigest:string;providerMessageId:string;occurredAtUtc:Date};
export type ConfirmationChallenge=ConfirmationChannel & {phoneNormalized:string;referenceDigest:string;createdAtUtc:Date;expiresAtUtc:Date;status:"PENDING"|"CONFIRMED"|"CONSUMED"|"CANCELLED"};
export function createConfirmationReference():string {return "";}
export function parseConfirmationMessage(_value:unknown):string|null {return null;}
export function collectLiveConfirmationEvidence(_channel:ConfirmationChannel,_event:ConfirmationInbound,_now:Date):ConfirmationEvidence|null{return null;}
export function matchesChallengeScope(_challenge:ConfirmationChallenge,_evidence:ConfirmationEvidence,_now:Date):boolean{return false;}
