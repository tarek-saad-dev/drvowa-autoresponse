import { createPublicKey, verify } from "node:crypto";
export type ExpectedReceiverIdentity={
 tenantId:string;businessId:string;integrationId:string;channelId:string;accountKey:string;
};
export type CanonicalReceiverEvidence=ExpectedReceiverIdentity&{
 mappingId:string;destinationPhone:string;observedSelfJid:string;evidenceDigest:string;
 verifierKeyId:string;observedAtMs:number;expiresAtMs:number;status:"ACTIVE"|"REVOKED";signature:string;
};
type TrustedVerifier={keyId:string;publicKeyPem:string};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SELF_JID=/^([1-9][0-9]{7,14})@s\.whatsapp\.net$/;
const DIGEST=/^[a-f0-9]{64}$/;
const KEY_ID=/^[A-Za-z0-9_-]{1,64}$/;
const SIG=/^[A-Za-z0-9_-]{86}$/;
const MAX_MAPPING_AGE_MS=300_000;

/** Exact versioned serialization for the independent channel-owner verifier.
 * No request input becomes evidence. Private signing key is never held by the
 * provider HTTP adapter. The public key is independently pinned by operator. */
export function canonicalReceiverSignaturePayload(row:Omit<CanonicalReceiverEvidence,"signature">):Buffer{
 return Buffer.from(JSON.stringify(["cut-club-verified-receiver-v2",row.mappingId,row.tenantId,
  row.businessId,row.integrationId,row.channelId,row.accountKey,row.destinationPhone,row.observedSelfJid,
  row.evidenceDigest,row.verifierKeyId,row.observedAtMs,row.expiresAtMs,row.status]),"utf8");
}
function validIdentity(row:ExpectedReceiverIdentity):boolean{
 return !!row&&[row.tenantId,row.businessId,row.integrationId,row.channelId].every(value=>typeof value==="string"&&UUID.test(value))&&
  typeof row.accountKey==="string"&&row.accountKey.length>0&&row.accountKey.length<=256;
}
/** Pure draft validator: expected identity must come from an already OTP-scope-
 * authenticated integration, trusted tenant enrollment, and live channel lookup.
 * The evidence must be fetched from the reviewed mapping store; no HTTP request
 * can create or choose this mapping. No number inference from accountKey or
 * maskedPhone. Signature alone does not verify the issuer's observation process. */
export function verifyCanonicalReceiverMapping(row:CanonicalReceiverEvidence|null,expected:ExpectedReceiverIdentity,key:TrustedVerifier,nowMs:number):
 (ExpectedReceiverIdentity&{destinationPhone:string})|null {
 if(!row||!key||!validIdentity(expected)||!validIdentity(row)||!UUID.test(row.mappingId)||
  row.tenantId!==expected.tenantId||row.businessId!==expected.businessId||row.integrationId!==expected.integrationId||
  row.channelId!==expected.channelId||row.accountKey!==expected.accountKey||row.status!=="ACTIVE")return null;
 const self=typeof row.observedSelfJid==="string"?SELF_JID.exec(row.observedSelfJid)?.[1]:undefined;
 if(!self||row.destinationPhone!==self||!DIGEST.test(row.evidenceDigest)||!KEY_ID.test(row.verifierKeyId)||row.verifierKeyId!==key.keyId||
  ![nowMs,row.observedAtMs,row.expiresAtMs].every(Number.isSafeInteger)||row.observedAtMs>nowMs||row.expiresAtMs<=nowMs||
  row.expiresAtMs<=row.observedAtMs||row.expiresAtMs-row.observedAtMs>MAX_MAPPING_AGE_MS||
  typeof row.signature!=="string"||!SIG.test(row.signature))return null;
 try{
   const signature=Buffer.from(row.signature,"base64url"),publicKey=createPublicKey(key.publicKeyPem);
   if(signature.length!==64||signature.toString("base64url")!==row.signature||publicKey.asymmetricKeyType!=="ed25519"||
      !verify(null,canonicalReceiverSignaturePayload(row),publicKey,signature))return null;
 }catch{return null;}
 return {...expected,destinationPhone:self};
}
