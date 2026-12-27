import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn(),resolve:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,sql:{UniqueIdentifier:"uuid",NVarChar:(n:number)=>"nvarchar"+n,DateTime2:"datetime2"}}));
vi.mock("@/modules/messaging/repository",()=>({resolveChannelByExternalAccountKey:m.resolve}));
import {recordOutboundReceipts,outboundReceiptSchema} from "@/modules/messaging/outbound-receipts";
const now=Date.parse("2026-12-06T12:00:00Z"), at=new Date(now).toISOString();
beforeEach(()=>{vi.resetAllMocks();m.resolve.mockResolvedValue({businessId:"tenant",channelConnectionId:"channel",runtimeEngine:"BAILEYS_V7"});m.query.mockResolvedValue({recordset:[{ProviderMessageID:"exact"}]});});
describe("durable positive delivery receipts",()=>{
 it("only updates the exact scoped current outbound row and preserves existing proof",async()=>{
  expect(await recordOutboundReceipts({accountKey:"wa",records:[{providerMessageId:"exact",observedAt:at},{providerMessageId:"exact",observedAt:at}]},now)).toEqual({acceptedIds:["exact"]});
  const [q,p]=m.query.mock.calls[0];for(const s of ["m.BusinessID=@businessId","m.ChannelConnectionID=@channelId","m.Direction=N'OUTBOUND'","m.IsHistorical=0","m.PrivacyPurgedAtUtc IS NULL","Latin1_General_100_BIN2","COALESCE(m.OutboundDeliveredAtUtc","VwPrivacyVisibleConversation","ch.ExternalAccountKey=@accountKey"])expect(q).toContain(s);
  expect(p.map((x:{name:string})=>x.name)).toEqual(["businessId","channelId","accountKey","id0","at0"]);
 });
 it("does not invent proof for absent, future or expired receipts",async()=>{
  m.query.mockResolvedValue({recordset:[]});
  expect(await recordOutboundReceipts({accountKey:"wa",records:[{providerMessageId:"exact",observedAt:at}]},now)).toEqual({acceptedIds:[]});
  m.query.mockClear();
  expect(await recordOutboundReceipts({accountKey:"wa",records:[{providerMessageId:"future",observedAt:new Date(now+120000).toISOString()},{providerMessageId:"old",observedAt:new Date(now-8*86400000).toISOString()}]},now)).toEqual({acceptedIds:[]});
  expect(m.query).not.toHaveBeenCalled();
 });
 it("rejects unknown engine and untrusted extra data",async()=>{
  m.resolve.mockResolvedValue({runtimeEngine:"BAILEYS_V6"});
  await expect(recordOutboundReceipts({accountKey:"wa",records:[{providerMessageId:"exact",observedAt:at}]},now)).rejects.toThrow();
  expect(m.query).not.toHaveBeenCalled();
  expect(outboundReceiptSchema.safeParse({accountKey:"wa",businessId:"other",records:[{providerMessageId:"exact",observedAt:at}]}).success).toBe(false);
  expect(outboundReceiptSchema.safeParse({accountKey:"wa",records:[{providerMessageId:"exact",observedAt:at,text:"private"}]}).success).toBe(false);
 });
});
