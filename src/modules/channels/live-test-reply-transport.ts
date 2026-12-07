import { reserveLiveTestReplayMarkers } from "./live-test-replay-marker";
import { getLiveTestConfig } from "./live-test-config";
import { getAccountStatus,sendAccountMessage,getAccountDeliveryEvidence } from "./runtime-client";
import { getChannelAiSettingByConnection } from "@/modules/ai/settings-repository";
import { unlimitedPilotEntitlement,resolveControlledLiveTestPilot } from "./live-test-pilot-policy";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { getAgent } from "@/modules/agents/service";
import { blocksAiContact,blocksPrivateContact } from "@/modules/messaging/private-contact-service";
import { isEscalationOwnerPhone } from "@/modules/escalations/service";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";
import { claimLiveTestReply,recordLiveTestReplySent } from "./live-test-reply-repository";
import { liveTestReplyEnvelope } from "./live-test-reply-policy";
import { getLiveTestAttempt,saveLiveTestEvidence,type LiveTestAttempt } from "./live-test-attempt-repository";

/** Disabled until the controlled pilot is explicitly authorized. Never retries a claimed send. */
export async function dispatchGeneratedLiveTestReply(businessId:string,token:string,jobId:string):Promise<boolean>{
  if(process.env.DRVO_LIVE_TEST_TRANSPORT_PILOT!=="true"||process.env.DRVO_LIVE_TEST_AI_PILOT!=="true"
    ||process.env.DRVO_LIVE_TEST_REPLY_PILOT!=="true")return false;
  const claim=await claimLiveTestReply(businessId,token,jobId);
  if(!claim)return false;
  const c=claim.challenge;
  if(resolveControlledLiveTestPilot(process.env,businessId)!==c.diagnostic.accountKey)return false;
  const [config,customer,diagnostic,connection,diagConnection,setting,snap]=await Promise.all([
    getLiveTestConfig(),getAccountStatus(c.customer.accountKey),getAccountStatus(c.diagnostic.accountKey),
    resolveChannelByExternalAccountKey(c.customer.accountKey),
    resolveChannelByExternalAccountKey(c.diagnostic.accountKey),
    getChannelAiSettingByConnection({businessId,channelConnectionId:c.channelConnectionId}),getEntitlementSnapshot(businessId)
  ]);
  const same=(actual:typeof customer,expected:typeof c.customer)=>actual.ready&&actual.state==="READY"
    &&actual.accountKey===expected.accountKey&&actual.lastConnectedAt===expected.connectedAt
    &&typeof actual.linkedPhone==="string"&&/^\+?[1-9]\d{7,14}$/.test(actual.linkedPhone)
    &&"+"+actual.linkedPhone.replace(/^\+/,"")===expected.phone;
  if(!config.enabled||config.revision!==c.configRevision||config.phone!==c.diagnostic.phone||!same(customer,c.customer)||!same(diagnostic,c.diagnostic)
    ||!connection?.isActive||connection.businessId!==businessId||connection.channelConnectionId!==c.channelConnectionId||connection.whatsappHistoryImportEnabled!==false||connection.status!=="ACTIVE"||connection.externalAccountKey!==c.customer.accountKey
    ||!diagConnection?.isActive||diagConnection.whatsappHistoryImportEnabled!==false||diagConnection.status!=="ACTIVE"||diagConnection.channelConnectionId.toLowerCase()!==config.diagnosticChannelConnectionId
    ||connection.whatsappResetAtUtc&&connection.whatsappResetAtUtc.getTime()>c.startedAt
    ||diagConnection.whatsappResetAtUtc&&diagConnection.whatsappResetAtUtc.getTime()>c.startedAt
    ||!setting?.autoReplyEnabled||setting.agentId!==claim.agentId||setting.enabledAtUtc?.getTime()!==claim.enabledAt
    ||!unlimitedPilotEntitlement(snap))return false;
  const [agent,diagSetting,privateAi,privateDiagnostic,owner,diagPlan]=await Promise.all([
    getAgent({businessId,agentId:claim.agentId}),
    getChannelAiSettingByConnection({businessId:diagConnection.businessId,channelConnectionId:diagConnection.channelConnectionId}),
    blocksAiContact(businessId,c.diagnostic.phone.slice(1),new Date(claim.generatedAt)),
    blocksPrivateContact(diagConnection.businessId,c.customer.phone.slice(1)),
    isEscalationOwnerPhone(businessId,c.diagnostic.phone.slice(1)),getEntitlementSnapshot(diagConnection.businessId)
  ]);
  if(!unlimitedPilotEntitlement(diagPlan)||!agent.isActive||diagSetting?.autoReplyEnabled||privateAi||privateDiagnostic||owner||Date.now()+10_000>=c.expiresAt)return false;
  const latest=await getLiveTestConfig();
  if(!latest.enabled||latest.revision!==c.configRevision||Date.now()+10_000>=c.expiresAt)return false;
  const message=liveTestReplyEnvelope(c.token,claim.text);
  if(!await reserveLiveTestReplayMarkers({challenge:c,sender:"customer",text:message,claimedAt:claim.claimedAt}))return false;
  if(Date.now()>=c.expiresAt)return false;
  const sent=await sendAccountMessage({accountKey:c.customer.accountKey,phone:c.diagnostic.phone.slice(1),
    message,idempotencyKey:"live-test:"+c.token+":ai-reply"});
  if(!sent.success||!sent.messageId?.trim())return false;
  return recordLiveTestReplySent(claim,sent.messageId);
}

/** Delivery ACK is distinct from the authenticated diagnostic inbound callback. */
export async function refreshLiveTestReplyDelivery(attempt:LiveTestAttempt):Promise<boolean>{
  const c=attempt.challenge,job=attempt.evidence.aiJob;
  if(!job||job.status!=="SENT"||!job.outboundProviderId||Date.now()>=c.expiresAt)return false;
  const statuses=await getAccountDeliveryEvidence(c.customer.accountKey,[job.outboundProviderId]);
  if(statuses.get(job.outboundProviderId)!=="DELIVERED")return false;
  for(let i=0;i<3;i++){
    const latest=await getLiveTestAttempt(c.businessId,c.token);
    if(!latest||latest.evidence.aiJob?.outboundProviderId!==job.outboundProviderId)return false;
    if(latest.evidence.aiDelivery?.status==="DELIVERED")return true;
    if(await saveLiveTestEvidence(latest,{...latest.evidence,aiDelivery:{accountKey:c.customer.accountKey,
      providerId:job.outboundProviderId,status:"DELIVERED",at:Date.now()}}))return true;
  }
  return false;
}
