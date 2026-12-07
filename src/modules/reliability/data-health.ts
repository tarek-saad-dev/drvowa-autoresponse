// Platform/operator metadata only. No customer content, paths, credentials or IDs.
// A short-lived, single-connection pool isolates this hourly check from AI queries.
import sql from "mssql";
import { statfs } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { getDbConfig,toMssqlConfig } from "@/lib/db/config";
import { evaluateDataHealth,type DataHealthInput } from "./data-health-policy";
const number=(value:unknown):number|null=>value===null||value===undefined||!Number.isFinite(Number(value))?null:Number(value);
export async function collectDataHealth():Promise<DataHealthInput>{
  const result:DataHealthInput={engine:null,backup:null,disk:null,retention:null};
  try {
    const fs=await statfs(process.cwd());
    if(fs.blocks>0)result.disk={availableMiB:Math.floor(fs.bavail*fs.bsize/1048576),totalMiB:Math.floor(fs.blocks*fs.bsize/1048576)};
  }catch{/* no paths in logs */}
  let pool:sql.ConnectionPool|undefined;
  try{
    pool=new sql.ConnectionPool({...toMssqlConfig(getDbConfig()),connectionTimeout:5000,requestTimeout:5000,pool:{min:0,max:1,idleTimeoutMillis:1000}});
    await pool.connect();
    try{
      const r=await pool.request().query(`SELECT CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) edition,
        TRY_CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) major,
        d.recovery_model_desc recovery,d.log_reuse_wait_desc logReuseWait,
        (SELECT SUM(CONVERT(bigint,size))*8.0/1024 FROM sys.database_files WHERE type=0) dataAllocatedMiB,
        (SELECT SUM(CONVERT(bigint,FILEPROPERTY(name,'SpaceUsed')))*8.0/1024 FROM sys.database_files WHERE type=0) dataUsedMiB,
        (SELECT SUM(CONVERT(bigint,size))*8.0/1024 FROM sys.database_files WHERE type=1) logAllocatedMiB
        FROM sys.databases d WHERE database_id=DB_ID()`);
      const x=r.recordset[0];if(x&&number(x.major)!==null&&number(x.dataAllocatedMiB)!==null&&number(x.logAllocatedMiB)!==null)result.engine={edition:String(x.edition),major:Number(x.major),recovery:String(x.recovery),logReuseWait:String(x.logReuseWait),dataAllocatedMiB:Number(x.dataAllocatedMiB),dataUsedMiB:number(x.dataUsedMiB),logAllocatedMiB:Number(x.logAllocatedMiB)};
    }catch{/* unavailable is explicit */}
    try{
      const r=await pool.request().query(`SELECT
        DATEDIFF_BIG(minute,MAX(CASE WHEN type='D' THEN backup_finish_date END),GETDATE()) fullAgeMinutes,
        DATEDIFF_BIG(minute,MAX(CASE WHEN type='L' AND is_copy_only=0 THEN backup_finish_date END),GETDATE()) logAgeMinutes
        FROM msdb.dbo.backupset WHERE database_name=DB_NAME() AND type IN('D','L') AND is_damaged=0 AND backup_size>0 AND backup_finish_date IS NOT NULL`);
      const x=r.recordset[0];if(x)result.backup={fullAgeMinutes:number(x.fullAgeMinutes),logAgeMinutes:number(x.logAgeMinutes)};
    }catch{/* no privilege escalation */}
    try{
      const r=await pool.request().query(`SELECT COUNT_BIG(*) businesses,
        COUNT_BIG(CASE WHEN p.AutomaticEnabledAtUtc IS NOT NULL AND p.RetentionDays IS NOT NULL THEN 1 END) automatic
        FROM dbo.TblBusiness b LEFT JOIN dbo.TblWhatsAppRetentionPreference p ON p.BusinessID=b.BusinessID
        WHERE EXISTS(SELECT 1 FROM dbo.TblChannelConnection c WHERE c.BusinessID=b.BusinessID AND c.Channel=N'WHATSAPP')`);
      const x=r.recordset[0];if(x)result.retention={businesses:Number(x.businesses),automatic:Number(x.automatic),workerEnabled:process.env.DRVO_PRIVACY_RETENTION_ENABLED==="true",mediaConfigured:Boolean(process.env.DRVO_MEDIA_STORAGE_DIR&&isAbsolute(process.env.DRVO_MEDIA_STORAGE_DIR))};
    }catch{/* no full-table message scans */}
  }catch{/* no raw SQL errors */}
  finally{if(pool)try{await pool.close();}catch{/* bounded check is best effort */}}
  return result;
}
export async function reportDataHealth(){
  const evidence=await collectDataHealth();
  const health=evaluateDataHealth(evidence);
  const report={sampledAtUtc:new Date().toISOString(),scope:"SQL metadata and app-local filesystem",backupVerification:"METADATA_ONLY_NOT_RESTORE_PROOF",...evidence,...health};
  if(health.status==="METADATA_OK")console.info("[data-health]",JSON.stringify(report));
  else console.warn("[data-health]",JSON.stringify(report));
  return report;
}
