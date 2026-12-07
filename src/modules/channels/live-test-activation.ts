import { ConflictError } from "@/lib/tenancy/errors";
import { getLiveTestConfig,setLiveTestEnabled } from "./live-test-config";
import { resolveChannelByExternalAccountKey } from "@/modules/messaging/repository";
import { getAccountStatus } from "./runtime-client";
import { getChannelAiSettingByConnection } from "@/modules/ai/settings-repository";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { resolveControlledLiveTestPilot,unlimitedPilotEntitlement } from "./live-test-pilot-policy";
import { evaluateLiveTestPreflight } from "./live-test-preflight-policy";

export async function updateLiveTestActivation(input:{enabled:boolean;revision:number;userId:string;businessId?:string;channelConnectionId?:string}){
 if(!input.enabled)return setLiveTestEnabled({...input,channelConnectionId:null});
 const config=await getLiveTestConfig();
 if(config.revision!==input.revision||!config.phone)throw new ConflictError("احفظ رقم الاختبار وحدّث الإعدادات أولًا.");
 const pilotBusiness=process.env.DRVO_LIVE_TEST_PILOT_BUSINESS_ID?.trim();
 const allowed=pilotBusiness?resolveControlledLiveTestPilot(process.env,pilotBusiness):null;
 if(!allowed||!input.businessId||!input.channelConnectionId||input.businessId.toLowerCase()===pilotBusiness?.toLowerCase())
  throw new ConflictError("التشغيل التجريبي غير معتمد على السيرفر.");
 const connection=await resolveChannelByExternalAccountKey(allowed);
 if(!connection?.isActive||connection.businessId!==input.businessId||connection.channelConnectionId!==input.channelConnectionId||connection.whatsappHistoryImportEnabled!==false||connection.status!=="ACTIVE"||connection.channel!=="WHATSAPP"||connection.provider!=="BAILEYS"||connection.externalAccountKey!==allowed)
  throw new ConflictError("اختار حساب الاختبار المعتمد على السيرفر.");
 const [runtime,ai,entitlement]=await Promise.all([
  getAccountStatus(allowed),getChannelAiSettingByConnection({businessId:input.businessId,channelConnectionId:input.channelConnectionId}),
  getEntitlementSnapshot(input.businessId)
 ]);
 if(runtime.accountKey!==allowed||evaluateLiveTestPreflight({configuredPhone:config.phone,ready:runtime.ready,state:runtime.state,
  linkedPhone:runtime.linkedPhone,autoReplyEnabled:ai?.autoReplyEnabled===true})!=="IDENTITY_MATCHED"||!unlimitedPilotEntitlement(entitlement))
  throw new ConflictError("حساب الاختبار غير جاهز أو الباقة غير معتمدة.");
 return setLiveTestEnabled({...input,channelConnectionId:input.channelConnectionId});
}
