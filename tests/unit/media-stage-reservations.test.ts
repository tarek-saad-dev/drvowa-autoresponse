import {describe,it,expect} from "vitest";
import {MAX_MEDIA_BYTES,MAX_STAGED_UPLOADS,reserveMediaStage,getTenantMediaStageSnapshot} from "@/modules/messaging/media-stage-reservations";
import {projectStorageWithUploads} from "@/modules/messaging/storage-budget-policy";
const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
describe("process-local media stage reservations",()=>{
 it("shares existing eight slots, tracks exact tenant and releases idempotently",()=>{
  const stages=Array.from({length:MAX_STAGED_UPLOADS},(_,i)=>reserveMediaStage(MAX_MEDIA_BYTES,i===0?b:a));
  try{
   expect(stages.every(Boolean)).toBe(true);
   expect(reserveMediaStage(1,a)).toBeNull();
   expect(getTenantMediaStageSnapshot(a.toUpperCase())).toMatchObject({activeUploads:7,reservedBytes:7*MAX_MEDIA_BYTES});
   expect(getTenantMediaStageSnapshot(b)).toMatchObject({activeUploads:1,reservedBytes:MAX_MEDIA_BYTES});
   stages[0]?.release();stages[0]?.release();
   expect(getTenantMediaStageSnapshot(b).reservedBytes).toBe(0);
  }finally{for(const stage of stages)stage?.release();}
  expect(getTenantMediaStageSnapshot(a).reservedBytes).toBe(0);
 });
 it("validates bounds without allocating entries",()=>{
  for(const n of [0,-1,1.5,MAX_MEDIA_BYTES+1])expect(()=>reserveMediaStage(n,a)).toThrow();
  expect(()=>reserveMediaStage(1,"invalid")).toThrow();
  expect(getTenantMediaStageSnapshot(a).activeUploads).toBe(0);
 });
 it("projects advisory headroom; unknown and pending purge are not free space",()=>{
  const input={knownBytes:1024**3-10,reservedBytes:20,mediaUnknownSizeRows:0,pendingPurgeRows:0,budgetGiB:1};
  expect(projectStorageWithUploads(input)).toMatchObject({state:"AT_OR_ABOVE_LIMIT",estimatedHeadroomBytes:0,guaranteedHeadroom:false,enforced:false});
  expect(projectStorageWithUploads({...input,knownBytes:100,pendingPurgeRows:1})).toMatchObject({state:"UNKNOWN",estimatedHeadroomBytes:null});
  expect(projectStorageWithUploads({...input,knownBytes:100,mediaUnknownSizeRows:1})).toMatchObject({state:"UNKNOWN",estimatedHeadroomBytes:null});
  expect(projectStorageWithUploads({...input,budgetGiB:null})).toMatchObject({state:"UNCONFIGURED",estimatedHeadroomBytes:null});
  expect(projectStorageWithUploads({...input,knownBytes:100})).toMatchObject({state:"BELOW_WARNING",estimatedHeadroomBytes:1024**3-120});
 });
});
