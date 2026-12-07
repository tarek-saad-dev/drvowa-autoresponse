import {describe,it,expect} from "vitest";
import {evaluateDataHealth,type DataHealthInput} from "@/modules/reliability/data-health-policy";
const base:DataHealthInput={engine:{edition:"Express Edition",major:16,recovery:"FULL",logReuseWait:"NOTHING",dataAllocatedMiB:328,dataUsedMiB:200,logAllocatedMiB:776},backup:{fullAgeMinutes:60,logAgeMinutes:10},disk:{availableMiB:83000,totalMiB:193000},retention:{businesses:2,automatic:2,workerEnabled:true,mediaConfigured:true}};
describe("data health policy",()=>{
 it("uses engine-specific data-file cap, not transaction log size",()=>{
   expect(evaluateDataHealth(base)).toMatchObject({status:"METADATA_OK",expressLimitMiB:10240});
   expect(evaluateDataHealth({...base,engine:{...base.engine!,major:17}}).expressLimitMiB).toBe(51200);
   expect(evaluateDataHealth({...base,engine:{...base.engine!,major:99}}).status).toBe("UNKNOWN");
   expect(evaluateDataHealth({...base,engine:{...base.engine!,dataAllocatedMiB:9000}}).issues).toContainEqual({code:"EXPRESS_CAPACITY_CRITICAL",severity:"CRITICAL"});
 });
 it("alerts on missing full/log backups and log reuse waiting for backup",()=>{
   const r=evaluateDataHealth({...base,engine:{...base.engine!,logReuseWait:"LOG_BACKUP"},backup:{fullAgeMinutes:1791*60,logAgeMinutes:null}});
   expect(r.status).toBe("CRITICAL");expect(r.issues.map(x=>x.code)).toEqual(["LOG_BACKUP_REQUIRED","FULL_BACKUP_MISSING_OR_STALE","LOG_BACKUP_MISSING_OR_STALE"]);
 });
 it("never invents missing evidence or requires logs for SIMPLE recovery",()=>{
   expect(evaluateDataHealth({...base,backup:null}).status).toBe("UNKNOWN");
   expect(evaluateDataHealth({...base,engine:{...base.engine!,recovery:"SIMPLE"},backup:{fullAgeMinutes:60,logAgeMinutes:null}}).status).toBe("METADATA_OK");
   expect(evaluateDataHealth({...base,disk:{availableMiB:4000,totalMiB:193000}}).status).toBe("CRITICAL");
 });
 it("reports retention gaps without changing policy",()=>{
   expect(evaluateDataHealth({...base,retention:{businesses:2,automatic:0,workerEnabled:false,mediaConfigured:false}}).issues.map(x=>x.code)).toEqual(["AUTOMATIC_RETENTION_UNAVAILABLE","RETENTION_NOT_CONFIGURED_FOR_ALL"]);
 });
});
