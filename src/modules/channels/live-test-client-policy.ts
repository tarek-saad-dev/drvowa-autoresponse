export type LiveTestClientView={attemptId:string;state:"running"|"verified"|"expired"|"invalidated";outbound:"waiting"|"verified";inbound:"waiting"|"verified";aiReply:"waiting"|"verified";startedAt:string;expiresAt:string;reply:string|null};
export function parseLiveTestClientView(value:unknown):LiveTestClientView|null{
 if(!value||typeof value!=="object")return null;
 const v=value as Record<string,unknown>;
 const isStep=(s:unknown)=>s==="waiting"||s==="verified";
 if(typeof v.attemptId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v.attemptId)
  ||!["running","verified","expired","invalidated"].includes(String(v.state))
  ||!isStep(v.outbound)||!isStep(v.inbound)||!isStep(v.aiReply)
  ||typeof v.startedAt!=="string"||typeof v.expiresAt!=="string"
  ||!Number.isFinite(Date.parse(v.startedAt))||!Number.isFinite(Date.parse(v.expiresAt))
  ||Date.parse(v.expiresAt)<=Date.parse(v.startedAt)||Date.parse(v.expiresAt)-Date.parse(v.startedAt)>90_000
  ||(v.reply!==null&&(typeof v.reply!=="string"||v.reply.length>1200)))return null;
 if(v.state==="verified"&&(v.outbound!=="verified"||v.inbound!=="verified"||v.aiReply!=="verified"||typeof v.reply!=="string"||!v.reply.trim()))return null;
 if(v.aiReply==="verified"&&v.inbound!=="verified")return null;
 return v as LiveTestClientView;
}
export function shouldOfferAfterPairing(previous:string|null,current:string|null):boolean{
 return current==="READY"&&(previous==="STARTING"||previous==="QR_REQUIRED"||previous==="CONNECTING");
}
export function shouldPollLiveTest(input:{open:boolean;ready:boolean;visible:boolean;paused:boolean;state:string|null;now:number;deadline:number}):boolean{
 return input.open&&input.ready&&input.visible&&!input.paused&&input.state==="running"&&input.now<input.deadline;
}
