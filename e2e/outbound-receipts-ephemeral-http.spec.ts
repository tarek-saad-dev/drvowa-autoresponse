import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {closePool,query,sql} from "../src/lib/db";

const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const str=(name:string,value:string,n=256)=>({name,type:sql.NVarChar(n),value});
const endpoint="/api/runtime/whatsapp/outbound-receipts";
async function seed(providerId:string,direction:"INBOUND"|"OUTBOUND"){
 const business=randomUUID(),channel=randomUUID(),contact=randomUUID(),conversation=randomUUID(),message=randomUUID();
 const account="wa_test_"+business;
 await query(`
 INSERT INTO dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
 VALUES(@business,N'Synthetic receipt HTTP',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
 INSERT INTO dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,Status,IsActive,ExternalAccountKey,RuntimeEngine)
 VALUES(@channel,@business,N'WHATSAPP',N'BAILEYS',N'ACTIVE',1,@account,N'BAILEYS_V7');
 INSERT INTO dbo.TblContact(ContactID,BusinessID,ChannelConnectionID,ExternalContactKey,PhoneNormalized)
 VALUES(@contact,@business,@channel,N'fixture@s.whatsapp.net',N'201001234567');
 INSERT INTO dbo.TblConversation(ConversationID,BusinessID,ChannelConnectionID,ContactID)
 VALUES(@conversation,@business,@channel,@contact);
 INSERT INTO dbo.TblMessage(MessageID,BusinessID,ConversationID,ChannelConnectionID,ContactID,Direction,Provider,ProviderMessageID,ContentType,TextContent,ReceivedAtUtc,CreatedAtUtc)
 VALUES(@message,@business,@conversation,@channel,@contact,@direction,N'baileys',@provider,N'TEXT',N'synthetic',SYSUTCDATETIME(),DATEADD(minute,-5,SYSUTCDATETIME()));`,
 [...Object.entries({business,channel,contact,conversation,message}).map(([name,value])=>uuid(name,value)),
 str("slug","receipt-http-"+business,100),str("account",account,64),str("provider",providerId),str("direction",direction,16)]);
 return {business,message,account};
}
test("actual Next receipt HTTP contract over isolated SQL; exact partial ACK and replay",async({request,baseURL})=>{
 expect(process.env.GITHUB_ACTIONS).toBe("true");expect(process.env.CI).toBe("true");
 expect(process.env.DRVO_TEST_ISOLATED_DB).toBe("1");expect(process.env.DB_NAME).toBe("crm_ephemeral_ci");expect(process.env.DB_SERVER).toBe("localhost");
 expect(baseURL).toBe("http://localhost:3000");expect(process.env.DRVOWA_RUNTIME_TOKEN).toBe("ci-synthetic-receipts-token-not-production");
 try{
  const identity=await query<{db:string}>("SELECT DB_NAME() db");
  expect(identity.recordset[0]?.db).toBe("crm_ephemeral_ci");
  const id="receipt-http-"+randomUUID(),a=await seed(id,"OUTBOUND"),b=await seed(id,"OUTBOUND"),c=await seed(id,"INBOUND");
  const at=new Date(Date.now()-3000).toISOString(),later=new Date().toISOString();
  const records=(providerMessageId:string,observedAt=at)=>({providerMessageId,observedAt});
  const data={accountKey:a.account,records:[records(id)]};
  const headers={Authorization:"Bearer "+process.env.DRVOWA_RUNTIME_TOKEN,"Content-Type":"application/json"};
  const post=(payload:unknown)=>request.post(endpoint,{headers,data:payload as object});
  const stamp=async(d:typeof a)=>(await query<{OutboundDeliveredAtUtc:Date|null}>("SELECT OutboundDeliveredAtUtc FROM dbo.TblMessage WHERE BusinessID=@business AND MessageID=@message",[uuid("business",d.business),uuid("message",d.message)])).recordset[0]?.OutboundDeliveredAtUtc?.toISOString()??null;
  expect((await request.post(endpoint,{data})).status()).toBe(401);
  expect((await request.post(endpoint,{headers:{...headers,Authorization:"Bearer wrong-synthetic"},data})).status()).toBe(401);
  expect((await post({...data,businessId:b.business})).status()).toBe(400);
  expect((await post({...data,records:[{...records(id),contactKey:"fixture"}]})).status()).toBe(400);
  expect((await post({...data,records:Array.from({length:51},()=>records(id))})).status()).toBe(400);
  expect((await request.post(endpoint,{headers,data:JSON.stringify({padding:"x".repeat(66000)})})).status()).toBe(400);
  expect(await stamp(a)).toBeNull();
  const inbound=await post({accountKey:c.account,records:[records(id)]});
  expect(inbound.status()).toBe(200);expect(await inbound.json()).toEqual({acceptedIds:[]});
  const partial=await post({accountKey:a.account,records:[records(id),records(id.toUpperCase()),records(id+" "),records("not-synced"),records(id)]});
  expect(partial.status()).toBe(200);expect(await partial.json()).toEqual({acceptedIds:[id]});
  expect(await stamp(a)).toBe(at);expect(await stamp(b)).toBeNull();expect(await stamp(c)).toBeNull();
  const retry=await post({accountKey:a.account,records:[records(id,later)]});
  expect(retry.status()).toBe(200);expect(await retry.json()).toEqual({acceptedIds:[id]});expect(await stamp(a)).toBe(at);
  await query("INSERT INTO dbo.TblWhatsAppRemovedContact(BusinessID,PhoneNormalized) VALUES(@business,N'201001234567')",[uuid("business",b.business)]);
  const hidden=await post({accountKey:b.account,records:[records(id)]});
  expect(hidden.status()).toBe(200);expect(await hidden.json()).toEqual({acceptedIds:[]});expect(await stamp(b)).toBeNull();
  console.info("[receipt-http-ci] bearer_and_bounds=PASS partial_ack=PASS first_proof=PASS tenant_privacy=PASS synthetic_only=true");
 }finally{await closePool();}
});
