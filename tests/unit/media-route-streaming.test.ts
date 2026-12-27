import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { mkdtemp,rm,readdir,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const mocks=vi.hoisted(()=>({query:vi.fn(),trx:vi.fn(),trxQuery:vi.fn(),execute:vi.fn(),bearer:vi.fn(),auth:vi.fn(),channel:vi.fn(),blocked:vi.fn(),lock:vi.fn()}));
vi.mock("@/lib/db",()=>({query:mocks.query,withTransaction:mocks.trx,sql:{UniqueIdentifier:"uuid",NVarChar:(n:number)=>"nvarchar:"+n,BigInt:"bigint",VarBinary:(n:number)=>"varbinary:"+n}}));
vi.mock("@/lib/api/runtime-auth",()=>({requireRuntimeBearer:mocks.bearer}));
vi.mock("@/lib/api/auth-context",()=>({requireApiBusiness:mocks.auth}));
vi.mock("@/modules/messaging/repository",()=>({resolveChannelByExternalAccountKey:mocks.channel}));
vi.mock("@/modules/messaging/private-contact-service",()=>({blocksPrivateContact:mocks.blocked}));
vi.mock("@/modules/messaging/privacy-storage-lock",()=>({lockPrivacyStorage:mocks.lock}));
vi.mock("@/lib/api/http",()=>({jsonOk:(x:unknown)=>Response.json(x),jsonError:(error:string,status:number,extra?:Record<string,unknown>)=>Response.json({error,...extra},{status}),handleApiError:()=>Response.json({error:"unavailable"},{status:503})}));
import { POST } from "@/app/api/runtime/whatsapp/media/route";
import { GET } from "@/app/api/inbox/media/[messageId]/route";
import {getTenantMediaStageSnapshot} from "@/modules/messaging/media-stage-reservations";
import { mediaKey } from "@/modules/messaging/media-storage";
const business="11111111-1111-4111-8111-111111111111",channel="22222222-2222-4222-8222-222222222222",message="33333333-3333-4333-8333-333333333333";
const key=mediaKey(channel,"provider-fixture"),current={MessageID:message,MediaStorageKey:null,PhoneNormalized:"201000000001",IsHistorical:false,PrivacyPurgedAtUtc:null,MediaExpiredAtUtc:null,IsCurrent:true};
let root:string;
function upload(){return new Request("http://local/api/runtime/whatsapp/media",{method:"POST",headers:{"authorization":"Bearer fixture","content-length":"5","x-drvo-account-key":"fixture","x-drvo-provider-message-id":"provider-fixture","x-drvo-media-mime":"audio/ogg"},body:"hello"});}
beforeEach(async()=>{
 vi.resetAllMocks();root=await mkdtemp(join(tmpdir(),"drvo-media-route-"));vi.stubEnv("DRVO_MEDIA_STORAGE_DIR",root);
 mocks.auth.mockResolvedValue({businessId:business});mocks.channel.mockResolvedValue({businessId:business,channelConnectionId:channel,whatsappHistoryImportEnabled:true});
 mocks.query.mockResolvedValue({recordset:[current]});mocks.blocked.mockResolvedValue(false);
 mocks.trxQuery.mockResolvedValue({recordset:[{IsCurrent:true,MediaStorageKey:null}]});
 mocks.execute.mockResolvedValue(1);mocks.trx.mockImplementation(async(fn)=>fn({query:mocks.trxQuery,execute:mocks.execute}));
});
afterEach(async()=>{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});});
describe("media route compatibility and privacy",()=>{
 it("commits the original key and tenant-scoped metadata, then streams an authenticated range",async()=>{
  mocks.trx.mockImplementationOnce(async(fn)=>{
   expect(getTenantMediaStageSnapshot(business.toUpperCase())).toMatchObject({activeUploads:1,reservedBytes:5});
   return fn({query:mocks.trxQuery,execute:mocks.execute});
  });
  const r=await POST(upload());expect(r.status).toBe(200);expect(getTenantMediaStageSnapshot(business)).toMatchObject({activeUploads:0,reservedBytes:0});expect(await r.json()).toEqual({stored:true,size:5});
  expect(await readdir(root)).toEqual([key]);expect(await readFile(join(root,key),"utf8")).toBe("hello");
  expect(mocks.lock).toHaveBeenCalledWith(expect.anything(),business);
  expect(mocks.execute.mock.calls[0][1]).toEqual(expect.arrayContaining([expect.objectContaining({name:"businessId",value:business}),expect.objectContaining({name:"channelId",value:channel}),expect.objectContaining({name:"key",value:key}),expect.objectContaining({name:"sha256",value:Buffer.from("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824","hex")})]));
  expect(mocks.execute.mock.calls[0][0]).toContain("MediaStoredAtUtc=SYSUTCDATETIME()");
  expect(mocks.execute.mock.calls[0][0]).toContain("MediaExpiredAtUtc IS NULL");
  mocks.query.mockResolvedValue({recordset:[{MediaStorageKey:key,MediaMimeType:"audio/ogg",MediaFileName:"a.ogg",MediaStorageBackend:null,MediaSizeBytes:5}]});
  const d=await GET(new Request("http://local",{headers:{range:"bytes=1-3"}}),{params:Promise.resolve({messageId:message})});
  expect(d.status).toBe(206);expect(d.headers.get("content-range")).toBe("bytes 1-3/5");expect(d.headers.get("cache-control")).toBe("private, no-store");expect(await d.text()).toBe("ell");
  const [statement,params]=mocks.query.mock.calls.at(-1)!;expect(statement).toContain("BusinessID=@businessId");expect(statement).toContain("VwPrivacyVisibleConversation");expect(statement).toContain("MediaExpiredAtUtc IS NULL");expect(statement).toContain("MediaStorageBackend");expect(params[0].value).toBe(business);
 });
 it("does not stage blocked history or publish if privacy changed during upload",async()=>{
  mocks.blocked.mockResolvedValue(true);expect(await (await POST(upload())).json()).toEqual({stored:false,ignored:true});
  expect(await readdir(root)).toEqual([]);expect(mocks.trx).not.toHaveBeenCalled();
  mocks.blocked.mockResolvedValue(false);mocks.trxQuery.mockResolvedValue({recordset:[{IsCurrent:false,MediaStorageKey:null}]});
  expect(await (await POST(upload())).json()).toEqual({stored:false,ignored:true});
  expect(await readdir(root)).toEqual([]);expect(mocks.execute).not.toHaveBeenCalled();
 });
 it("never restages independently expired media",async()=>{
  mocks.query.mockResolvedValue({recordset:[{...current,MediaExpiredAtUtc:new Date()}]});
  expect(await (await POST(upload())).json()).toEqual({stored:false,ignored:true});
  expect(mocks.trx).not.toHaveBeenCalled();expect(await readdir(root)).toEqual([]);
 });
 it("never falls back to local files for a remote or unknown backend",async()=>{
  expect((await POST(upload())).status).toBe(200);
  for(const backend of ["S3","UNKNOWN"]){
   mocks.query.mockResolvedValue({recordset:[{MediaStorageKey:key,MediaStorageBackend:backend,MediaSizeBytes:5}]});
   const d=await GET(new Request("http://local"),{params:Promise.resolve({messageId:message})});expect(d.status).toBe(503);
  }
  expect(await readFile(join(root,key),"utf8")).toBe("hello");
 });
 it("never stages an already-referenced duplicate or reads another tenant's absent record",async()=>{
  mocks.query.mockResolvedValue({recordset:[{...current,MediaStorageKey:key}]});
  expect(await (await POST(upload())).json()).toEqual({stored:true,duplicate:true});expect(mocks.trx).not.toHaveBeenCalled();
  mocks.query.mockResolvedValue({recordset:[]});
  const d=await GET(new Request("http://local"),{params:Promise.resolve({messageId:message})});expect(d.status).toBe(404);
  expect(await readdir(root)).toEqual([]);
 });
 it("preserves a published object on uncertain SQL commit and repairs exact retry only",async()=>{
  mocks.trx.mockImplementationOnce(async(fn)=>{await fn({query:mocks.trxQuery,execute:mocks.execute});throw Error("uncertain commit");});
  expect((await POST(upload())).status).toBe(503);expect(getTenantMediaStageSnapshot(business).reservedBytes).toBe(0);expect(await readdir(root)).toEqual([key]);
  expect((await POST(upload())).status).toBe(200);expect(await readdir(root)).toEqual([key]);
 });
});
