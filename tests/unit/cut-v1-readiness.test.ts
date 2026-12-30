import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({admin:vi.fn(),tx:vi.fn(),query:vi.fn(),db:vi.fn()}));
vi.mock("@/modules/platform-admin/service",()=>({requirePlatformAdmin:mocks.admin}));
vi.mock("@/lib/db",()=>({getDbConfig:mocks.db,sql:{NVarChar:(n:number)=>n},withTransaction:mocks.tx}));
import {AuthError,ForbiddenError} from "@/lib/tenancy/errors";
import {GET} from "@/app/api/admin/whatsapp/cut-v1-readiness/route";
import {readCutV1Readiness} from "@/modules/otp/message-confirmation-v1-readiness";

const meta=(exactTableExists:boolean,absenceProvable=true)=>({databaseMatches:true,exactTableExists,absenceProvable,conflictingObject:false});
const req=(suffix="")=>new Request("http://localhost/synthetic-readiness"+suffix);
const result=(row:unknown)=>({recordset:[row]});
beforeEach(()=>{
 mocks.admin.mockResolvedValue({});mocks.db.mockReturnValue({database:"synthetic-db",password:"never-emit"});
 mocks.tx.mockImplementation(async fn=>fn({query:mocks.query}));
 mocks.query.mockReset();
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID","11111111-1111-4111-8111-111111111111");
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID","22222222-2222-4222-8222-222222222222");
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID","33333333-3333-4333-8333-333333333333");
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201011111111");
});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
describe("fixed existing SUPER_ADMIN V1 readiness",()=>{
 it("never checks config or SQL on auth denial; no raw error details",async()=>{
  mocks.admin.mockRejectedValueOnce(new AuthError("secret details"));
  const unauthorized=await GET(req());expect(unauthorized.status).toBe(401);expect(await unauthorized.json()).toEqual({code:"UNAUTHORIZED"});
  mocks.admin.mockRejectedValueOnce(new ForbiddenError("secret details"));
  const denied=await GET(req());expect(denied.status).toBe(403);expect(await denied.json()).toEqual({code:"FORBIDDEN"});
  expect(mocks.admin).toHaveBeenCalledWith({roles:["SUPER_ADMIN"]});
  expect(mocks.db).not.toHaveBeenCalled();expect(mocks.tx).not.toHaveBeenCalled();expect(mocks.query).not.toHaveBeenCalled();
 });
 it("rejects any query input before readiness SQL",async()=>{
  const response=await GET(req("?sql=SELECT%201"));expect(response.status).toBe(400);
  expect(mocks.tx).not.toHaveBeenCalled();expect(mocks.query).not.toHaveBeenCalled();
 });
 it("returns exactly the four booleans with no-store; absent table never gets a data query",async()=>{
  mocks.query.mockResolvedValueOnce(result(meta(false))).mockResolvedValueOnce(result(meta(false)));
  const response=await GET(req());expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true,exactTableExists:false,activePendingOrConfirmed:false});
  expect(mocks.query).toHaveBeenCalledTimes(2);
  expect(mocks.query.mock.calls.every(c=>!String(c[0]).includes("WHERE Status IN"))).toBe(true);
  expect(mocks.tx).toHaveBeenCalledWith(expect.any(Function)); // no separate pool configuration
 });
 it("fails closed on missing metadata visibility, wrong database, wrong object, changed metadata, malformed result and SQL failure",async()=>{
  for(const bad of [meta(false,false),{...meta(false),databaseMatches:false},{...meta(false),conflictingObject:true},{...meta(true),exactTableExists:1}]){
   mocks.query.mockReset().mockResolvedValueOnce(result(bad));
   const r=await GET(req());expect(r.status).toBe(503);expect(await r.json()).toEqual({code:"READINESS_UNAVAILABLE"});
  }
  mocks.query.mockReset().mockResolvedValueOnce(result(meta(false))).mockResolvedValueOnce(result(meta(true)));
  expect((await GET(req())).status).toBe(503);
  mocks.query.mockReset().mockRejectedValueOnce(new Error("raw secret SQL error"));
  const failed=await GET(req());expect(await failed.json()).toEqual({code:"READINESS_UNAVAILABLE"});
 });
 it("for an existing exact table queries only active presence and rechecks metadata",async()=>{
  mocks.query.mockResolvedValueOnce(result(meta(true,false))).mockResolvedValueOnce(result({activePendingOrConfirmed:true})).mockResolvedValueOnce(result(meta(true,false)));
  expect(await readCutV1Readiness()).toEqual({v1FlagEnabled:true,requiredScopeConfigComplete:true,exactTableExists:true,activePendingOrConfirmed:true});
  expect(mocks.query.mock.calls[1][0]).toContain("WHERE Status IN ('PENDING','CONFIRMED') AND ExpiresAtUtc>SYSUTCDATETIME()");
 });
});
