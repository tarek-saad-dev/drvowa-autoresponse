import { reserveLiveTestReplayMarkers } from "./live-test-replay-marker";
import { resolveControlledLiveTestPilot,unlimitedPilotEntitlement } from "./live-test-pilot-policy";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { ConflictError } from "@/lib/tenancy/errors";
import { getAccountStatus, sendAccountMessage, getAccountDeliveryEvidence } from "./runtime-client";
import { getLiveTestConfig } from "./live-test-config";
import { claimLiveTestSend, getLiveTestAttempt, saveLiveTestEvidence, type LiveTestAttempt } from "./live-test-attempt-repository";
import { liveTestProbeText, type LiveTestEvidence } from "./live-test-proof";

/** Internal transport adapter. No public endpoint calls this until isolation is verified. */
export async function dispatchLiveTestProbe(attempt: LiveTestAttempt, direction: "outbound" | "inbound"): Promise<"recorded" | "already_claimed" | "unconfirmed"> {
  // Explicit fail-closed pilot switch; not exposed as an admin toggle yet.
  if (process.env.DRVO_LIVE_TEST_TRANSPORT_PILOT !== "true") throw new ConflictError("LIVE_TEST_TRANSPORT_DISABLED");
  const c=attempt.challenge;
  if(resolveControlledLiveTestPilot(process.env,c.businessId)!==c.diagnostic.accountKey)throw new ConflictError("LIVE_TEST_PILOT_DISABLED");
  const [config,customer,diagnostic,diagConnection,customerPlan,customerConnection]=await Promise.all([
    getLiveTestConfig(),getAccountStatus(c.customer.accountKey),getAccountStatus(c.diagnostic.accountKey),resolveChannelByExternalAccountKey(c.diagnostic.accountKey),getEntitlementSnapshot(c.businessId),resolveChannelByExternalAccountKey(c.customer.accountKey),
  ]);
  if(!customerConnection?.isActive||customerConnection.businessId!==c.businessId||customerConnection.channelConnectionId!==c.channelConnectionId||customerConnection.whatsappHistoryImportEnabled!==false||diagConnection?.whatsappHistoryImportEnabled!==false||!diagConnection?.isActive||diagConnection.status!=="ACTIVE"||diagConnection.channelConnectionId.toLowerCase()!==config.diagnosticChannelConnectionId||!unlimitedPilotEntitlement(customerPlan)||!unlimitedPilotEntitlement(await getEntitlementSnapshot(diagConnection.businessId)))throw new ConflictError("LIVE_TEST_ENTITLEMENT_BLOCKED");
  const same=(actual:typeof customer,expected:typeof c.customer)=>
    actual.ready && actual.state==="READY" && actual.accountKey===expected.accountKey
    && actual.lastConnectedAt===expected.connectedAt
    && typeof actual.linkedPhone==="string"
    && /^\+?[1-9]\d{7,14}$/.test(actual.linkedPhone)
    && "+"+actual.linkedPhone.replace(/^\+/,"")===expected.phone;
  if(!config.enabled||config.revision!==c.configRevision || config.phone!==c.diagnostic.phone
    || !same(customer,c.customer) || !same(diagnostic,c.diagnostic)
    || Date.now()>=c.expiresAt) throw new ConflictError("LIVE_TEST_SESSION_CHANGED");
  const claimed=await claimLiveTestSend(attempt,direction);
  if(!claimed)return "already_claimed";
  const at=direction==="outbound"?claimed.outboundClaimedAt:claimed.inboundClaimedAt;
  if(at===null || Date.now()>=c.expiresAt)return "unconfirmed";
  const sender=direction==="outbound"?c.customer:c.diagnostic;
  const receiver=direction==="outbound"?c.diagnostic:c.customer;
  const message=liveTestProbeText(c,direction);
  if(!await reserveLiveTestReplayMarkers({challenge:c,sender:direction==="outbound"?"customer":"diagnostic",text:message,claimedAt:at}))return "unconfirmed";
  if(Date.now()>=c.expiresAt)return "unconfirmed";
  // Claim remains even on timeout. Never resend an ambiguous probe.
  const sent=await sendAccountMessage({accountKey:sender.accountKey,phone:receiver.phone.slice(1),
    message,idempotencyKey:"live-test:"+c.token+":"+direction});
  if(!sent.success || !sent.messageId?.trim())return "unconfirmed";
  const key=direction==="outbound"?"customerSend":"diagnosticSend";
  const observation={accountKey:sender.accountKey,peerPhone:receiver.phone,providerId:sent.messageId,at};
  for(let tries=0;tries<3;tries++){
    const latest=await getLiveTestAttempt(c.businessId,c.token);
    if(!latest)return "unconfirmed";
    if(latest.evidence[key])return latest.evidence[key]?.providerId===observation.providerId?"recorded":"unconfirmed";
    if(await saveLiveTestEvidence(latest,{...latest.evidence,[key]:observation}))return "recorded";
  }
  return "unconfirmed";
}

/** Query recipient delivery ACK via the existing runtime; never promote UNKNOWN/SENT to DELIVERED. */
export async function refreshLiveTestOutboundDelivery(attempt:LiveTestAttempt):Promise<boolean>{
  const c=attempt.challenge,send=attempt.evidence.customerSend;
  if(!send || Date.now()>=c.expiresAt || send.accountKey!==c.customer.accountKey)return false;
  const statuses=await getAccountDeliveryEvidence(send.accountKey,[send.providerId]);
  if(statuses.get(send.providerId)!=="DELIVERED")return false;
  const evidence:LiveTestEvidence={...attempt.evidence,customerDelivery:{
    accountKey:send.accountKey,providerId:send.providerId,status:"DELIVERED",at:Date.now(),
  }};
  return saveLiveTestEvidence(attempt,evidence);
}
