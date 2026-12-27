// Reuses the existing process-local staging concurrency budget. No SQL,
// timers, files, provider IDs or durable reservation records.
export const MAX_MEDIA_BYTES=24*1024*1024;
export const MAX_STAGED_UPLOADS=8;
type Entry={businessId:string|null;bytes:number};
type Registry={entries:Map<symbol,Entry>};
const g=globalThis as typeof globalThis & {__drvoMediaStagesV1?:Registry};
const registry=g.__drvoMediaStagesV1??(g.__drvoMediaStagesV1={entries:new Map()});
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function reserveMediaStage(bytes:number,businessId?:string){
 if(!Number.isSafeInteger(bytes)||bytes<1||bytes>MAX_MEDIA_BYTES)throw Error("INVALID_STAGE_BYTES");
 if(businessId!==undefined&&!uuid.test(businessId))throw Error("INVALID_STAGE_SCOPE");
 if(registry.entries.size>=MAX_STAGED_UPLOADS)return null;
 const token=Symbol();
 registry.entries.set(token,{businessId:businessId?.toLowerCase()??null,bytes});
 return {release(){registry.entries.delete(token);}};
}
export function getTenantMediaStageSnapshot(businessId:string){
 if(!uuid.test(businessId))throw Error("INVALID_STAGE_SCOPE");
 let activeUploads=0,reservedBytes=0;
 const id=businessId.toLowerCase();
 for(const entry of registry.entries.values())if(entry.businessId===id){activeUploads++;reservedBytes+=entry.bytes;}
 return {activeUploads,reservedBytes,scope:"CURRENT_PROCESS_ONLY" as const,sampledAtUtc:new Date().toISOString(),distributed:false as const};
}
