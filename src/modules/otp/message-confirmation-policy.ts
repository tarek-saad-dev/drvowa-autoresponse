import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseOptionalUtc } from "@/modules/messaging/content";

/** Pure acceptance contract. Not itself a login or a session issuer. */
export type ConfirmationChannel = {businessId:string;channelConnectionId:string;accountKey:string};
export type ConfirmationInbound = {accountKey:string;provider:string;providerMessageId:string;externalContactKey:string;sourceRemoteJid?:string;sourceIsBroadcast?:boolean;fromMe:boolean;isGroup:boolean;upsertType:string;messageTimestamp?:string|number|null;receivedAt?:string|number|null;content?:unknown};
export type ConfirmationEvidence=ConfirmationChannel & {phoneNormalized:string;referenceDigest:string;providerMessageId:string;occurredAtUtc:Date};
export type ConfirmationChallenge=ConfirmationChannel & {phoneNormalized:string;referenceDigest:string;createdAtUtc:Date;expiresAtUtc:Date;status:"PENDING"|"CONFIRMED"|"CONSUMED"|"CANCELLED"};

export const MESSAGE_CONFIRMATION_TTL_MS = 120_000;
const MAX_CLOCK_SKEW_MS = 5_000;
const REFERENCE = /^[A-Za-z0-9_-]{32}$/;
const DIRECT_PHONE = /^([1-9][0-9]{7,14})@s\.whatsapp\.net$/;
export const MESSAGE_CONFIRMATION_PREFIX = "CUT CLUB: أؤكد تسجيل الدخول. طلب: ";

export function createConfirmationReference():string {
  return randomBytes(24).toString("base64url");
}
export function confirmationMessage(reference:string):string {
  if(!REFERENCE.test(reference))throw new Error("Invalid confirmation reference");
  return MESSAGE_CONFIRMATION_PREFIX + reference;
}
export function parseConfirmationMessage(value:unknown):string|null {
  if(typeof value!=="string"||!value.startsWith(MESSAGE_CONFIRMATION_PREFIX))return null;
  const reference=value.slice(MESSAGE_CONFIRMATION_PREFIX.length);
  return REFERENCE.test(reference)?reference:null;
}
/** A private-looking reference must never enter generic message/AI handling, including after a pause.
 * A prefix-only ordinary customer question is not a credential. */
export function hasPrivateConfirmationReference(value:unknown):boolean {
  return typeof value==="string"&&value.startsWith(MESSAGE_CONFIRMATION_PREFIX)&&
    /^[A-Za-z0-9_-]{32}/.test(value.slice(MESSAGE_CONFIRMATION_PREFIX.length).trimStart());
}
export function confirmationReferenceDigest(channel:ConfirmationChannel,phone:string,reference:string):string {
  const secret=process.env.OTP_HMAC_SECRET?.trim();
  if(!secret||Buffer.byteLength(secret,"utf8")<32||!REFERENCE.test(reference))throw new Error("Confirmation policy not configured");
  return createHmac("sha256",secret).update(JSON.stringify(["cut-club-message-confirmation-v1",channel.businessId,channel.channelConnectionId,channel.accountKey,phone,reference])).digest("hex");
}
export function collectLiveConfirmationEvidence(channel:ConfirmationChannel,event:ConfirmationInbound,now:Date):ConfirmationEvidence|null {
  if(!channel.businessId||!channel.channelConnectionId||!channel.accountKey||
     event.accountKey!==channel.accountKey||event.provider!=="baileys"||
     event.fromMe!==false||event.isGroup!==false||event.sourceIsBroadcast===true||
     event.upsertType.toLowerCase()!=="notify"||!event.providerMessageId||event.providerMessageId.length>256)return null;
  const phone=DIRECT_PHONE.exec(event.externalContactKey)?.[1] ?? (/^[1-9]\d{7,14}$/.test(event.externalContactKey)?event.externalContactKey:null);
  const original=DIRECT_PHONE.exec(event.sourceRemoteJid??"")?.[1];
  // Unknown original identity (including unresolved LID) cannot authorize message login.
  if(!phone||phone!==original)return null;
  const occurredAtUtc=parseOptionalUtc(event.messageTimestamp);
  const receivedAt=parseOptionalUtc(event.receivedAt);
  const time=occurredAtUtc?.getTime(),current=now.getTime();
  if(time===undefined||!Number.isFinite(current)||time>current+MAX_CLOCK_SKEW_MS||time<current-MESSAGE_CONFIRMATION_TTL_MS)return null;
  if(receivedAt&&(receivedAt.getTime()>current+MAX_CLOCK_SKEW_MS||receivedAt.getTime()<time-MAX_CLOCK_SKEW_MS))return null;
  // Do not interpret media captions, quoted messages or arbitrary metadata as login intent.
  const raw=event.content;
  const explicitText=typeof raw==="string"?raw:
    raw&&typeof raw==="object"&&!Array.isArray(raw)&&Object.keys(raw).length===1
      ? (raw as Record<string,unknown>).text ?? (raw as Record<string,unknown>).conversation ?? (raw as Record<string,unknown>).body
      : null;
  const reference=parseConfirmationMessage(explicitText);
  if(!reference)return null;
  return {...channel,phoneNormalized:phone,referenceDigest:confirmationReferenceDigest(channel,phone,reference),providerMessageId:event.providerMessageId,occurredAtUtc:occurredAtUtc!};
}
function sameDigest(a:string,b:string):boolean {
  return /^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
}
export function matchesChallengeScope(challenge:ConfirmationChallenge,evidence:ConfirmationEvidence,now:Date):boolean {
  const created=challenge.createdAtUtc.getTime(),expires=challenge.expiresAtUtc.getTime(),received=evidence.occurredAtUtc.getTime(),current=now.getTime();
  return challenge.status==="PENDING"&&challenge.businessId===evidence.businessId&&
    challenge.channelConnectionId===evidence.channelConnectionId&&challenge.accountKey===evidence.accountKey&&
    challenge.phoneNormalized===evidence.phoneNormalized&&sameDigest(challenge.referenceDigest,evidence.referenceDigest)&&
    [created,expires,received,current].every(Number.isFinite)&&created<=current&&expires>current&&
    expires-created<=MESSAGE_CONFIRMATION_TTL_MS&&received>=created&&received<expires&&received<=current+MAX_CLOCK_SKEW_MS;
}
