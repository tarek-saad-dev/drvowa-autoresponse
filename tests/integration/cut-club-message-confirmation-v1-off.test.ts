import {randomUUID} from "node:crypto";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {closePool,query,sql} from "@/lib/db";
import {ingestWhatsAppInbound} from "@/modules/messaging/service";
import {confirmationMessage} from "@/modules/otp/message-confirmation-policy";
import {acceptMessageConfirmation,messageConfirmationConfig} from "@/modules/otp/message-confirmation-service";
const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="cut_club_message_test_ci"&&process.env.DB_SERVER==="localhost";
const businessId=randomUUID(),integrationId=randomUUID(),channelConnectionId=randomUUID(),accountKey="synthetic-v1-off-"+randomUUID();
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const txt=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
describe.runIf(isolated)("real V1 hard-OFF private inbound suppression, synthetic SQL only",()=>{
 beforeAll(async()=>{
  await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
    VALUES(@business,N'Synthetic V1 OFF',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
    INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status) VALUES(@integration,@business,N'DRVO_ERP',N'ACTIVE');
    INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
    VALUES(@channel,@business,N'WHATSAPP',N'BAILEYS',@account,N'ACTIVE',1);`,
    [uuid("business",businessId),uuid("integration",integrationId),uuid("channel",channelConnectionId),txt("slug","v1-off-"+businessId),txt("account",accountKey)]);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID",businessId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID",integrationId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID",channelConnectionId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201022222222");
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_V2_ENABLED","true");
 });
 afterAll(async()=>{vi.unstubAllEnvs();await closePool();});
 it("real inbound listener suppresses private reference and never stores ordinary message with env flag true",async()=>{
  expect(messageConfirmationConfig()).toBeNull();
  const phone="201011111111",providerMessageId=randomUUID(),now=new Date().toISOString();
  const event={accountKey,provider:"baileys" as const,providerMessageId,externalContactKey:phone+"@s.whatsapp.net",
    sourceRemoteJid:phone+"@s.whatsapp.net",sourceIsBroadcast:false,fromMe:false,isGroup:false,upsertType:"notify",
    messageTimestamp:now,receivedAt:now,content:confirmationMessage("B".repeat(32))};
  expect(await acceptMessageConfirmation({businessId,channelConnectionId,accountKey},event)).toBe(false);
  expect(await ingestWhatsAppInbound(event)).toMatchObject({outcome:"ignored",reason:"login_confirmation"});
  const rows=await query(`SELECT MessageID FROM dbo.TblMessage WHERE ChannelConnectionID=@channel AND ProviderMessageID=@provider`,
   [uuid("channel",channelConnectionId),txt("provider",providerMessageId)]);
  expect(rows.recordset).toHaveLength(0);
 });
});
