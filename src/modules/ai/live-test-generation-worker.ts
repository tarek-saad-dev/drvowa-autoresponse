import { getAgent } from "@/modules/agents/service";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";
import { getAccountStatus } from "@/modules/channels/runtime-client";
import { dispatchGeneratedLiveTestReply } from "@/modules/channels/live-test-reply-transport";
import { unlimitedPilotEntitlement,resolveControlledLiveTestPilot } from "@/modules/channels/live-test-pilot-policy";
import { getLiveTestConfig } from "@/modules/channels/live-test-config";
import { blocksAiContact } from "@/modules/messaging/private-contact-service";
import { isEscalationOwnerPhone } from "@/modules/escalations/service";
import { listItems } from "@/modules/knowledge/service";
import { getChannelAiSettingByConnection } from "./settings-repository";
import { createGeminiProvider, AiProviderError } from "./gemini-provider";
import { selectRelevantKnowledge } from "./knowledge-retrieval";
import { MAX_KNOWLEDGE_CHARS, type AiReplyProvider } from "./provider";
import { claimNextLiveTestGeneration, finishLiveTestGeneration } from "./live-test-generation-repository";
import { canGenerateLiveTestReply, LIVE_TEST_AI_QUESTION } from "./live-test-generation-policy";

/**
 * Runs inside the existing AI worker on an idle slot, separate from customer
 * conversation jobs. No ERP calls, normal inbox writes, or outbound send.
 * Pilot remains disabled pending authoritative entitlement and isolation review.
 */
export async function processNextLiveTestGeneration(provider?:AiReplyProvider):Promise<void>{
  if(process.env.DRVO_LIVE_TEST_TRANSPORT_PILOT!=="true" || process.env.DRVO_LIVE_TEST_AI_PILOT!=="true")return;
  const job=await claimNextLiveTestGeneration();
  if(!job)return;
  const c=job.challenge, e=job.evidence;
  const blocked=(code:string)=>finishLiveTestGeneration(job,{status:"BLOCKED",code});
  try{
    if(resolveControlledLiveTestPilot(process.env,c.businessId)!==c.diagnostic.accountKey){await blocked("PILOT_DISABLED");return;}
    if(!canGenerateLiveTestReply(c,e,Date.now())){await blocked("INBOUND_NOT_VERIFIED");return;}
    const [config,connection,setting,customer,diagnostic,diagConnection]=await Promise.all([
      getLiveTestConfig(),resolveChannelByExternalAccountKey(c.customer.accountKey),
      getChannelAiSettingByConnection({businessId:c.businessId,channelConnectionId:c.channelConnectionId}),
      getAccountStatus(c.customer.accountKey),getAccountStatus(c.diagnostic.accountKey),resolveChannelByExternalAccountKey(c.diagnostic.accountKey),
    ]);
    const same=(actual:typeof customer,expected:typeof c.customer)=>actual.ready && actual.state==="READY"
      && actual.accountKey===expected.accountKey && actual.lastConnectedAt===expected.connectedAt
      && typeof actual.linkedPhone==="string" && /^\+?[1-9]\d{7,14}$/.test(actual.linkedPhone)
      && "+"+actual.linkedPhone.replace(/^\+/,"")===expected.phone;
    if(!config.enabled||config.revision!==c.configRevision || config.phone!==c.diagnostic.phone
      || !diagConnection?.isActive || diagConnection.whatsappHistoryImportEnabled!==false || diagConnection.status!=="ACTIVE" || diagConnection.channelConnectionId.toLowerCase()!==config.diagnosticChannelConnectionId
      || !connection?.isActive || connection.whatsappHistoryImportEnabled!==false || connection.businessId!==c.businessId || connection.channelConnectionId!==c.channelConnectionId || connection.status!=="ACTIVE" || connection.externalAccountKey!==c.customer.accountKey
      || !same(customer,c.customer) || !same(diagnostic,c.diagnostic)){await blocked("SESSION_CHANGED");return;}
    if(!setting?.autoReplyEnabled || !setting.enabledAtUtc || e.customerReceive!.at<setting.enabledAtUtc.getTime()
      || (connection.whatsappResetAtUtc && e.customerReceive!.at<connection.whatsappResetAtUtc.getTime())){
      await blocked("AI_DISABLED_OR_STALE");return;
    }
    const peer=c.diagnostic.phone.slice(1);
    if(await blocksAiContact(c.businessId,peer,new Date(e.customerReceive!.at)) || await isEscalationOwnerPhone(c.businessId,peer)){
      await blocked("PRIVATE_OR_OWNER_CONTACT");return;
    }
    const agent=await getAgent({businessId:c.businessId,agentId:setting.agentId});
    if(!agent.isActive){await blocked("AGENT_NOT_AVAILABLE");return;}
    const [snap,diagPlan,diagSetting]=await Promise.all([getEntitlementSnapshot(c.businessId),getEntitlementSnapshot(diagConnection.businessId),getChannelAiSettingByConnection({businessId:diagConnection.businessId,channelConnectionId:diagConnection.channelConnectionId})]);
    if(!unlimitedPilotEntitlement(snap)||!unlimitedPilotEntitlement(diagPlan)||diagSetting?.autoReplyEnabled){
      await blocked("ENTITLEMENT_BLOCKED");return;
    }
    const recentMessages=[{messageId:e.customerReceive!.ingestedMessageId!,direction:"INBOUND" as const,textContent:LIVE_TEST_AI_QUESTION,createdAtUtc:new Date(e.customerReceive!.at)}];
    const knowledge=selectRelevantKnowledge({items:await listItems({businessId:c.businessId,includeInactive:false}),recentMessages,maxChars:MAX_KNOWLEDGE_CHARS});
    const latest=await getLiveTestConfig();
    const liveSetting=await getChannelAiSettingByConnection({businessId:c.businessId,channelConnectionId:c.channelConnectionId});
    if(!latest.enabled||latest.revision!==c.configRevision || !liveSetting?.autoReplyEnabled || liveSetting.agentId!==setting.agentId
      || liveSetting.enabledAtUtc?.getTime()!==setting.enabledAtUtc.getTime()
      || Date.now()+10_000>=c.expiresAt || await blocksAiContact(c.businessId,peer,new Date(e.customerReceive!.at))){
      await blocked("CONFIG_CHANGED_OR_EXPIRED");return;
    }
    const generated=await (provider??createGeminiProvider()).generateReply({
      businessId:c.businessId,conversationId:"live-test:"+job.jobId,
      agent:{name:agent.name,roleTitle:agent.roleTitle,language:agent.language,dialect:agent.dialect,tone:agent.tone,instructions:agent.instructions},
      knowledge,recentMessages,customerPhoneHint:null,liveContext:null,
    });
    if(!generated.text.trim() || !generated.model.trim()){await finishLiveTestGeneration(job,{status:"FAILED",code:"GEMINI_EMPTY"});return;}
    // GENERATED is not SENT or readiness proof. A future transport stage must
    // independently verify delivery and the exact recipient observation.
    const persisted=await finishLiveTestGeneration(job,{status:"GENERATED",text:generated.text,model:generated.model,agentId:setting.agentId,enabledAt:setting.enabledAtUtc});
    if(persisted)await dispatchGeneratedLiveTestReply(c.businessId,c.token,job.jobId);
  }catch(error){
    await finishLiveTestGeneration(job,{status:"FAILED",code:error instanceof AiProviderError?error.code:"GENERATION_FAILED"});
  }
}
