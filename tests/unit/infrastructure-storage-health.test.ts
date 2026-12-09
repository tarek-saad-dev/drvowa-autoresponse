import {afterEach,beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({collect:vi.fn(),inventory:vi.fn(),integrity:vi.fn(),lstat:vi.fn(),statfs:vi.fn()}));
vi.mock("@/modules/reliability/data-health",()=>({collectDataHealth:m.collect}));
vi.mock("@/modules/messaging/media-inventory-db",()=>({collectMediaInventory:m.inventory,collectMediaIntegrity:m.integrity}));
vi.mock("node:fs/promises",()=>({lstat:m.lstat,statfs:m.statfs}));
import {inspectInfrastructureStorage,inspectInfrastructureMedia,inspectInfrastructureIntegrity} from "@/modules/platform-admin/infrastructure-storage-health";
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("DRVO_MEDIA_STORAGE_DIR","/synthetic-media");m.lstat.mockResolvedValue({isDirectory:()=>true,isSymbolicLink:()=>false});m.statfs.mockResolvedValue({blocks:100000,bavail:50000,bsize:4096});});
afterEach(()=>vi.unstubAllEnvs());
describe("admin infrastructure metadata",()=>{
 it("keeps missing metadata explicit and distinguishes backup metadata from recovery proof",async()=>{
  m.collect.mockResolvedValue({engine:null,backup:null,disk:null,retention:null});
  const r=await inspectInfrastructureStorage();
  expect(r).toMatchObject({status:"UNKNOWN",recoveryProof:"NOT_VERIFIED_BY_THIS_CHECK",backupVerification:"METADATA_ONLY_NOT_RESTORE_PROOF",mediaDisk:{totalMiB:390,availableMiB:195}});
  expect(m.inventory).not.toHaveBeenCalled();
 });
 it("refuses implicit media directories and labels truncated scans",async()=>{
  vi.stubEnv("DRVO_MEDIA_STORAGE_DIR","");
  expect(await inspectInfrastructureMedia()).toMatchObject({status:"UNAVAILABLE",inventory:null});
  expect(m.inventory).not.toHaveBeenCalled();
  vi.stubEnv("DRVO_MEDIA_STORAGE_DIR","/synthetic-media");
  m.inventory.mockResolvedValue({rootState:"AVAILABLE",referenceSampleTruncated:true,directorySampleTruncated:false});
  expect(await inspectInfrastructureMedia()).toMatchObject({status:"PARTIAL",sampleLimit:200});
  expect(m.inventory).toHaveBeenCalledWith(200);
 });
 it("reports integrity as unavailable, empty, partial or review required without implying full proof",async()=>{
  vi.stubEnv("DRVO_MEDIA_STORAGE_DIR","");
  expect(await inspectInfrastructureIntegrity()).toMatchObject({status:"UNAVAILABLE",integrity:null});expect(m.integrity).not.toHaveBeenCalled();
  vi.stubEnv("DRVO_MEDIA_STORAGE_DIR","/synthetic-media");
  for(const [sampledRows,verifiedRows,referenceSampleTruncated,status] of [[0,0,false,"EMPTY_SAMPLE"],[10,10,true,"PARTIAL"],[2,1,false,"REVIEW_REQUIRED"],[1,1,false,"SAMPLED"]] as const){
   m.integrity.mockResolvedValue({rootState:"AVAILABLE",sampledRows,verifiedRows,referenceSampleTruncated});
   expect(await inspectInfrastructureIntegrity()).toMatchObject({status,sampleLimit:10,byteBudget:64*1024*1024,recoveryProof:"NOT_VERIFIED_BY_THIS_CHECK"});
  }
  expect(m.integrity).toHaveBeenCalledWith(10);
 });
 it("does not run concurrent metadata and media scans, and releases the guard after failure",async()=>{
  let fail:(e:Error)=>void=()=>{};
  m.collect.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
  const first=inspectInfrastructureStorage();
  const observed=expect(first).rejects.toThrow("fixture");
  await expect(inspectInfrastructureMedia()).rejects.toThrow("STORAGE_CHECK_IN_PROGRESS");
  await expect(inspectInfrastructureIntegrity()).rejects.toThrow("STORAGE_CHECK_IN_PROGRESS");expect(m.integrity).not.toHaveBeenCalled();
  fail(Error("fixture"));await observed;
  m.inventory.mockResolvedValue({rootState:"AVAILABLE",referenceSampleTruncated:false,directorySampleTruncated:false});
  expect(await inspectInfrastructureMedia()).toMatchObject({status:"SAMPLED"});
 });
});
