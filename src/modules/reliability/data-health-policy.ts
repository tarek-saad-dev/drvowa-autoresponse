// Pure policy: missing evidence is never reported as healthy.
export type DataHealthInput = {
  engine: {edition:string;major:number;recovery:string;logReuseWait:string;dataAllocatedMiB:number;dataUsedMiB:number|null;logAllocatedMiB:number} | null;
  backup: {fullAgeMinutes:number|null;logAgeMinutes:number|null} | null;
  disk: {availableMiB:number;totalMiB:number} | null;
  retention: {businesses:number;automatic:number;workerEnabled:boolean;mediaConfigured:boolean} | null;
};
export type DataHealthIssue = {code:string;severity:"CRITICAL"|"WARNING"|"UNKNOWN"};
export function evaluateDataHealth(input:DataHealthInput) {
  const issues:DataHealthIssue[]=[];
  const add=(code:string,severity:DataHealthIssue["severity"])=>issues.push({code,severity});
  const e=input.engine;
  const expressLimitMiB=e&&/express/i.test(e.edition)?e.major===17?51200:e.major>=10&&e.major<=16?10240:null:null;
  const capacityRatio=expressLimitMiB&&e?e.dataAllocatedMiB/expressLimitMiB:null;
  if(!e)add("SQL_CAPACITY_UNAVAILABLE","UNKNOWN");
  else {
    if(/express/i.test(e.edition)&&expressLimitMiB===null)add("EXPRESS_LIMIT_UNVERIFIED","UNKNOWN");
    if(capacityRatio!==null&&capacityRatio>=0.85)add("EXPRESS_CAPACITY_CRITICAL","CRITICAL");
    else if(capacityRatio!==null&&capacityRatio>=0.70)add("EXPRESS_CAPACITY_WARNING","WARNING");
    if(e.logReuseWait==="LOG_BACKUP")add("LOG_BACKUP_REQUIRED","CRITICAL");
  }
  if(!input.backup)add("BACKUP_METADATA_UNAVAILABLE","UNKNOWN");
  else {
    const full=input.backup.fullAgeMinutes,log=input.backup.logAgeMinutes;
    if(full===null||!Number.isFinite(full)||full<0||full>1440)add("FULL_BACKUP_MISSING_OR_STALE","CRITICAL");
    if(e?.recovery==="FULL"||e?.recovery==="BULK_LOGGED"){
      if(log===null||!Number.isFinite(log)||log<0||log>30)add("LOG_BACKUP_MISSING_OR_STALE","CRITICAL");
      else if(log>15)add("LOG_BACKUP_RPO_WARNING","WARNING");
    }
  }
  if(!input.disk)add("LOCAL_DISK_UNAVAILABLE","UNKNOWN");
  else {
    const free=input.disk.availableMiB/input.disk.totalMiB;
    if(free<0.10||input.disk.availableMiB<5120)add("LOCAL_DISK_CRITICAL","CRITICAL");
    else if(free<0.25||input.disk.availableMiB<20480)add("LOCAL_DISK_WARNING","WARNING");
  }
  if(!input.retention)add("RETENTION_METADATA_UNAVAILABLE","UNKNOWN");
  else {
    if(!input.retention.workerEnabled||!input.retention.mediaConfigured)add("AUTOMATIC_RETENTION_UNAVAILABLE","WARNING");
    if(input.retention.automatic<input.retention.businesses)add("RETENTION_NOT_CONFIGURED_FOR_ALL","WARNING");
  }
  const status:"CRITICAL"|"UNKNOWN"|"WARNING"|"METADATA_OK"=issues.some(i=>i.severity==="CRITICAL")?"CRITICAL":issues.some(i=>i.severity==="UNKNOWN")?"UNKNOWN":issues.length?"WARNING":"METADATA_OK";
  return {expressLimitMiB,capacityRatio,issues,status};
}
