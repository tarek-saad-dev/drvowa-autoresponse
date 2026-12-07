import {createHash} from "node:crypto";
import {query,sql,withTransaction} from "@/lib/db";
import {derivePhoneNormalized} from "@/modules/messaging/content";
import type {SyntheticProbeEvent} from "./live-test-isolation-policy";
import type {LiveTestChallenge} from "./live-test-proof";

const CAPACITY=30_000;
function fingerprint(accountKey:string,peerPhone:string,direction:"INBOUND"|"OUTBOUND",text:string){
 return createHash("sha256").update(JSON.stringify([accountKey,peerPhone,direction,text]),"utf8").digest();
}
/** Save both exact directions before attempting a network send.
 * No message text, raw phone, account identifier or nonce is retained here.
 * Markers prove isolation only, never delivery or AI readiness.
 */
export async function reserveLiveTestReplayMarkers(input:{challenge:LiveTestChallenge;sender:"customer"|"diagnostic";text:string;claimedAt:number}):Promise<boolean>{
 const {challenge:c,claimedAt,text}=input;
 if(!Number.isFinite(claimedAt)||claimedAt<c.startedAt||claimedAt>=c.expiresAt||Date.now()>=c.expiresAt)return false;
 const sender=c[input.sender],receiver=c[input.sender==="customer"?"diagnostic":"customer"];
 const out=fingerprint(sender.accountKey,receiver.phone.slice(1),"OUTBOUND",text);
 const incoming=fingerprint(receiver.accountKey,sender.phone.slice(1),"INBOUND",text);
 return withTransaction(async trx=>{
  const lock=await trx.query<{Result:number}>(`DECLARE @r int;
   EXEC @r=sys.sp_getapplock @Resource=N'drvo:whatsapp-live-test:replay-markers',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=3000;
   SELECT @r AS Result;`);
  if((lock.recordset[0]?.Result??-1)<0)return false;
  const count=await trx.query<{Count:number}>("SELECT COUNT(*) AS Count FROM dbo.TblWhatsAppLiveTestReplayMarker");
  if((count.recordset[0]?.Count??CAPACITY)>CAPACITY-2)return false;
  await trx.execute(`
   INSERT dbo.TblWhatsAppLiveTestReplayMarker(Fingerprint,ClaimedAtUtc,ExpiresAtUtc)
   SELECT v.Fingerprint,@claimed,@expires FROM (VALUES(@out),(@in)) v(Fingerprint)
   WHERE NOT EXISTS(SELECT 1 FROM dbo.TblWhatsAppLiveTestReplayMarker m WHERE m.Fingerprint=v.Fingerprint)`,
   [{name:"out",type:sql.Binary(32),value:out},{name:"in",type:sql.Binary(32),value:incoming},
    {name:"claimed",type:sql.DateTime2,value:new Date(Math.floor(claimedAt/1000)*1000)},
    {name:"expires",type:sql.DateTime2,value:new Date(c.expiresAt)}]);
  return true;
 });
}
export async function isKnownLiveTestReplay(event:SyntheticProbeEvent):Promise<boolean>{
 const phone=derivePhoneNormalized(event.contactKey);
 if(!phone||!event.content||!event.providerId.trim()||!Number.isFinite(event.occurredAt))return false;
 const hash=fingerprint(event.accountKey,phone,event.direction,event.content);
 const result=await query<{Found:number}>(`SELECT TOP(1) 1 AS Found FROM dbo.TblWhatsAppLiveTestReplayMarker
  WHERE Fingerprint=@hash AND ClaimedAtUtc<=@at AND ExpiresAtUtc>@at`,
  [{name:"hash",type:sql.Binary(32),value:hash},{name:"at",type:sql.DateTime2,value:new Date(event.occurredAt)}]);
 return result.recordset.length>0;
}
