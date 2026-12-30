import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
vi.mock("@/modules/platform-admin/service",()=>({requirePlatformAdmin:vi.fn(async()=>({}))})); // synthetic route authorization only; denied path unit-tested
import {closePool,query,sql} from "@/lib/db";
import {GET} from "@/app/api/admin/whatsapp/cut-v1-readiness/route";
const isolated=process.env.DRVO_TEST_ISOLATED_DB==="1"&&process.env.DB_NAME==="cut_v1_readiness_test_ci"&&process.env.DB_SERVER==="localhost"&&process.env.CI==="true";
const request=()=>new Request("http://localhost/synthetic-admin-readiness");
const businessId=randomUUID(),integrationId=randomUUID(),channelId=randomUUID();
const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const txt=(name:string,value:string)=>({name,type:sql.NVarChar(256),value});
describe.runIf(isolated)("fixed in-process V1 readiness against shared disposable provider SQL only",()=>{
 beforeAll(()=>{
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID",businessId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID",integrationId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID",channelId);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201011111111");
 });
 afterAll(async()=>{vi.unstubAllEnvs();await closePool();});
 it("only reports table absence when visible, rejects a same-name view, and reports active existence without writes",async()=>{
  const first=await GET(request());
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true,exactTableExists:false,activePendingOrConfirmed:false});
  // Synthetic wrong-type object; never treat as absence.
  await query(`CREATE VIEW dbo.TblCutClubMessageConfirmation AS SELECT 1 AS SyntheticOnly`);
  try {const conflict=await GET(request());expect(conflict.status).toBe(503);expect(await conflict.json()).toEqual({code:"READINESS_UNAVAILABLE"});}
  finally{await query(`DROP VIEW dbo.TblCutClubMessageConfirmation`);}
  await query(await readFile("docs/cut-club-message-confirmation-draft/apply-schema.sql","utf8"));
  await query(`INSERT dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status)
    VALUES(@business,N'Synthetic readiness',@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE');
    INSERT dbo.TblIntegration(IntegrationID,BusinessID,Type,Status) VALUES(@integration,@business,N'DRVO_ERP',N'ACTIVE');
    INSERT dbo.TblChannelConnection(ChannelConnectionID,BusinessID,Channel,Provider,ExternalAccountKey,Status,IsActive)
    VALUES(@channel,@business,N'WHATSAPP',N'BAILEYS',N'synthetic-readiness',N'ACTIVE',1);`,
    [uuid("business",businessId),uuid("integration",integrationId),uuid("channel",channelId),txt("slug","readiness-"+businessId)]);
  const seed=async(expired:boolean,confirmed:boolean,digest:string)=>{
   await query(`DECLARE @now DATETIME2=SYSUTCDATETIME();
    INSERT dbo.TblCutClubMessageConfirmation(ChallengeID,BusinessID,IntegrationID,ChannelConnectionID,ExternalAccountKey,RequestID,
       PhoneNormalized,Purpose,ReferenceDigest,Status,CreatedAtUtc,ExpiresAtUtc,ConfirmedAtUtc,InboundProviderMessageID)
    VALUES(@id,@business,@integration,@channel,N'synthetic-readiness',@request,N'201022222222',N'LOGIN',@digest,
      CASE WHEN @confirmed=1 THEN 'CONFIRMED' ELSE 'PENDING' END,DATEADD(SECOND,CASE WHEN @expired=1 THEN -121 ELSE 0 END,@now),
      DATEADD(SECOND,CASE WHEN @expired=1 THEN -1 ELSE 120 END,@now),
      CASE WHEN @confirmed=1 THEN @now ELSE NULL END,CASE WHEN @confirmed=1 THEN N'synthetic-inbound' ELSE NULL END);`,
    [uuid("id",randomUUID()),uuid("request",randomUUID()),uuid("business",businessId),uuid("integration",integrationId),
     uuid("channel",channelId),txt("digest",digest),{name:"expired",type:sql.Bit,value:expired},{name:"confirmed",type:sql.Bit,value:confirmed}]);
  };
  await seed(true,false,"a".repeat(64));
  const expired=await GET(request());expect(expired.status).toBe(200);
  expect(await expired.json()).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true,exactTableExists:true,activePendingOrConfirmed:false});
  await seed(false,true,"b".repeat(64));
  // Digest/status snapshots exist only in disposable fixture assertions, not in any receipt.
  const snapshot=async()=> (await query(`SELECT ReferenceDigest,Status,CreatedAtUtc,ExpiresAtUtc,ConfirmedAtUtc,ConsumedAtUtc FROM dbo.TblCutClubMessageConfirmation ORDER BY ReferenceDigest`)).recordset;
  const before=await snapshot(),read=await GET(request());expect(read.status).toBe(200);
  expect(await read.json()).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true,exactTableExists:true,activePendingOrConfirmed:true});
  expect(read.headers.get("cache-control")).toContain("no-store");
  expect(await snapshot()).toEqual(before);
  vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","false");
  expect(await (await GET(request())).json()).toEqual({v1FlagEnabled:false,requiredScopeConfigComplete:true,exactTableExists:true,activePendingOrConfirmed:true});
 });
});
