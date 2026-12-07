import { ConflictError,ForbiddenError,NotFoundError } from "@/lib/tenancy/errors";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { getChannelAiSettingByConnection } from "@/modules/ai/settings-repository";
import { getAgent } from "@/modules/agents/service";
import { blocksPrivateContact,blocksAiContact } from "@/modules/messaging/private-contact-service";
import { isEscalationOwnerPhone } from "@/modules/escalations/service";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";
import { findWhatsAppConnection } from "./repository";
import { getAccountStatus,type RuntimeAccountStatus } from "./runtime-client";
import { getLiveTestConfig } from "./live-test-config";
import { createLiveTestAttempt,getLiveTestAttemptByPublicId,type LiveTestAttempt } from "./live-test-attempt-repository";
import { createLiveTestChallenge,evaluateLiveTestEvidence,type LiveTestChallenge } from "./live-test-proof";
import { dispatchLiveTestProbe,refreshLiveTestOutboundDelivery } from "./live-test-transport";
import { refreshLiveTestReplyDelivery } from "./live-test-reply-transport";
import { resolveControlledLiveTestPilot,unlimitedPilotEntitlement } from "./live-test-pilot-policy";

export async function isLiveTestPilotAvailable(businessId:string):Promise<boolean>{
 if(!resolveControlledLiveTestPilot(process.env,businessId))return false;
 const config=await getLiveTestConfig();
 return config.enabled&&!!config.phone&&!!config.diagnosticChannelConnectionId;
}
function requirePilot(businessId:string):string{
 const key=resolveControlledLiveTestPilot(process.env,businessId);
 if(!key)throw new ForbiddenError("اختبار الاتصال غير متاح حاليًا.");
 return key;
}
function toSession(status:RuntimeAccountStatus):LiveTestChallenge["customer"]{
 const raw=status.linkedPhone??"";
 return {accountKey:status.accountKey,phone:/^\+?[1-9]\d{7,14}$/.test(raw)?"+"+raw.replace(/^\+/,""):"",
  connectedAt:status.lastConnectedAt??"",ready:status.ready&&status.state==="READY"};
}
async function context(businessId:string){
 const diagKey=requirePilot(businessId);
 const [config,found,diag]=await Promise.all([
  getLiveTestConfig(),findWhatsAppConnection({businessId}),resolveChannelByExternalAccountKey(diagKey)
 ]);
 if(!config.enabled||!config.phone||!found?.externalAccountKey||!found.isActive||found.status!=="ACTIVE"
  ||!diag?.isActive||diag.status!=="ACTIVE"||diag.externalAccountKey!==diagKey
  ||diag.channelConnectionId.toLowerCase()!==config.diagnosticChannelConnectionId||diag.businessId===businessId||found.externalAccountKey===diagKey)throw new ConflictError("حساب الاختبار غير جاهز.");
 const [customerStatus,diagnosticStatus,customerConnection,setting,diagSetting,customerPlan,diagPlan]=await Promise.all([
  getAccountStatus(found.externalAccountKey),getAccountStatus(diagKey),resolveChannelByExternalAccountKey(found.externalAccountKey),
  getChannelAiSettingByConnection({businessId,channelConnectionId:found.channelConnectionId}),
  getChannelAiSettingByConnection({businessId:diag.businessId,channelConnectionId:diag.channelConnectionId}),
  getEntitlementSnapshot(businessId),getEntitlementSnapshot(diag.businessId)
 ]);
 const customer=toSession(customerStatus),diagnostic=toSession(diagnosticStatus);
 if(customerConnection?.whatsappHistoryImportEnabled!==false||diag.whatsappHistoryImportEnabled!==false)throw new ConflictError("التشغيل التجريبي يتطلب إيقاف استيراد السجل على الحسابين مسبقًا.");
 if(!customerConnection?.isActive||customerConnection.status!=="ACTIVE"||customerConnection.businessId!==businessId
  ||customerConnection.channelConnectionId!==found.channelConnectionId||customer.accountKey!==found.externalAccountKey
  ||diagnostic.accountKey!==diagKey||!customer.ready||!diagnostic.ready||!customer.phone||!customer.connectedAt
  ||!diagnostic.connectedAt||customer.phone===diagnostic.phone||diagnostic.phone!==config.phone
  ||diagSetting?.autoReplyEnabled||!setting?.autoReplyEnabled||!setting.enabledAtUtc)
  throw new ConflictError("تعذر التحقق من الجلسة أو إعدادات الموظف الذكي.");
 // Until a separately metered test allowance exists, only unlimited pilot
 // plans are eligible. No usage charge, add-on consumption or finite cap bypass.
 if(!unlimitedPilotEntitlement(customerPlan)||!unlimitedPilotEntitlement(diagPlan))
  throw new ConflictError("الاختبار التجريبي متاح فقط للحسابات المعتمدة ذات الباقات غير المحدودة.");
 const now=Date.now();
 const [agent,privateCustomer,privateDiag,owner]=await Promise.all([
  getAgent({businessId,agentId:setting.agentId}),
  blocksAiContact(businessId,diagnostic.phone.slice(1),new Date(now)),
  blocksPrivateContact(diag.businessId,customer.phone.slice(1)),
  isEscalationOwnerPhone(businessId,diagnostic.phone.slice(1))
 ]);
 if(!agent.isActive||privateCustomer||privateDiag||owner)throw new ConflictError("إعدادات الخصوصية أو الموظف تمنع الاختبار.");
 return {config,found,customer,diagnostic,customerReset:customerConnection.whatsappResetAtUtc?.getTime()??0,
  diagnosticReset:diag.whatsappResetAtUtc?.getTime()??0,enabledAt:setting.enabledAtUtc.getTime()};
}
function safeView(attempt:LiveTestAttempt,result:ReturnType<typeof evaluateLiveTestEvidence>){
 return {attemptId:attempt.publicId,state:result.state,outbound:result.outbound,inbound:result.inbound,aiReply:result.aiReply,
   startedAt:new Date(attempt.challenge.startedAt).toISOString(),expiresAt:new Date(attempt.challenge.expiresAt).toISOString(),
   reply:result.aiReply==="verified"?attempt.evidence.diagnosticAiReceive?.text??null:null};
}
export async function startControlledLiveTest(businessId:string){
 const ctx=await context(businessId);
 const challenge=createLiveTestChallenge({businessId,channelConnectionId:ctx.found.channelConnectionId,
  configRevision:ctx.config.revision,customer:ctx.customer,diagnostic:ctx.diagnostic,now:Date.now()});
 const attempt=await createLiveTestAttempt(challenge);
 // Start records a claim; an explicit advance request drives bounded transport.
 return safeView(attempt,evaluateLiveTestEvidence(challenge,{now:Date.now(),configRevision:ctx.config.revision,
  customer:ctx.customer,diagnostic:ctx.diagnostic},attempt.evidence));
}
export async function advanceControlledLiveTest(businessId:string,publicId:string){
 requirePilot(businessId);
 let attempt=await getLiveTestAttemptByPublicId(businessId,publicId);
 if(!attempt)throw new NotFoundError("الاختبار غير موجود.");
 const c=attempt.challenge;
 const invalid=()=>safeView(attempt!,{state:"invalidated",outbound:"waiting",inbound:"waiting",aiReply:"waiting"});
 if(Date.now()>=c.expiresAt)return safeView(attempt,{state:"expired",outbound:"waiting",inbound:"waiting",aiReply:"waiting"});
 let ctx:Awaited<ReturnType<typeof context>>;
 try{ctx=await context(businessId);}catch(error){if(error instanceof ConflictError||error instanceof ForbiddenError)return invalid();throw error;}
 if(ctx.found.channelConnectionId!==c.channelConnectionId||ctx.customerReset>c.startedAt
  ||ctx.diagnosticReset>c.startedAt||ctx.enabledAt>c.startedAt)return invalid();
 const proof=()=>evaluateLiveTestEvidence(c,{now:Date.now(),configRevision:ctx.config.revision,
  customer:ctx.customer,diagnostic:ctx.diagnostic},attempt!.evidence);
 let result=proof();
 if(result.state!=="running")return safeView(attempt,result);
 // One bounded network action per advance. No automatic ambiguous-send retry.
 if(!attempt.outboundClaimedAt){
  await dispatchLiveTestProbe(attempt,"outbound");
 }else if(attempt.evidence.customerSend&&!attempt.evidence.customerDelivery){
  await refreshLiveTestOutboundDelivery(attempt);
 }else if(result.outbound==="verified"&&!attempt.inboundClaimedAt){
  await dispatchLiveTestProbe(attempt,"inbound");
 }else if(attempt.evidence.aiJob?.status==="SENT"&&!attempt.evidence.aiDelivery){
  await refreshLiveTestReplyDelivery(attempt);
 }
 attempt=await getLiveTestAttemptByPublicId(businessId,publicId);
 if(!attempt)throw new NotFoundError("الاختبار غير موجود.");
 // Re-check config and session identity before reporting terminal success.
 result=proof();
 if(result.state==="verified"){
  try{ctx=await context(businessId);}catch(error){if(error instanceof ConflictError||error instanceof ForbiddenError)return invalid();throw error;}
  if(ctx.found.channelConnectionId!==c.channelConnectionId||ctx.customerReset>c.startedAt||ctx.diagnosticReset>c.startedAt||ctx.enabledAt>c.startedAt)return invalid();
  result=proof();
 }
 return safeView(attempt,result);
}
