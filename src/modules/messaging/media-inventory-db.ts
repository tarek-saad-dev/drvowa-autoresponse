import sql from "mssql";
import { getDbConfig,toMssqlConfig } from "@/lib/db/config";
import { mediaRoot } from "./media-storage";
import { auditMediaInventory,type MediaInventoryReader,AUDIT_LIMIT } from "./media-inventory";
import {auditMediaIntegrity,INTEGRITY_LIMIT,type IntegrityReference} from "./media-integrity-audit";

// Operator-only, low-priority metadata sampling on a dedicated single SQL connection.
export async function collectMediaInventory(limit=AUDIT_LIMIT){
 if(!Number.isInteger(limit)||limit<1||limit>AUDIT_LIMIT)throw Error("INVALID_MEDIA_AUDIT_SCOPE");
 const pool=new sql.ConnectionPool({...toMssqlConfig(getDbConfig()),connectionTimeout:5000,requestTimeout:8000,pool:{min:0,max:1,idleTimeoutMillis:1000}});
 try{
  await pool.connect();
  const reader:MediaInventoryReader={
   async listReferences(limit){
    if(!Number.isInteger(limit)||limit<1||limit>AUDIT_LIMIT+1)throw Error("INVALID_LIMIT");
    const result=await pool.request().input("limit",sql.Int,limit).query<{MediaStorageKey:string;MediaSizeBytes:number|null}>(`
     SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
     SELECT TOP(@limit) MediaStorageKey,MediaSizeBytes FROM dbo.TblMessage
     WHERE MediaStorageKey IS NOT NULL ORDER BY MessageID OPTION(MAXDOP 1)`);
    return result.recordset.map(r=>{
     const n=Number(r.MediaSizeBytes);
     return {key:String(r.MediaStorageKey),declaredBytes:r.MediaSizeBytes!=null&&Number.isSafeInteger(n)&&n>=0?n:null};
    });
   },
   async findReferencedKeys(keys){
    if(!keys.length||keys.length>100)throw Error("INVALID_BATCH");
    const request=pool.request();
    const names=keys.map((key,i)=>{request.input("k"+i,sql.NVarChar(128),key);return "@k"+i;});
    // Use normal collation conservatively: case/padding variants must prevent
    // an unreferenced claim. Normalize only to the candidate's exact key.
    const result=await request.query<{MediaStorageKey:string}>(`
     SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
     SELECT DISTINCT MediaStorageKey FROM dbo.TblMessage
     WHERE MediaStorageKey IN (${names.join(",")}) OPTION(MAXDOP 1)`);
    const candidates=new Set(keys);
    const found=new Set<string>();
    for(const row of result.recordset){
     const normalized=String(row.MediaStorageKey).trimEnd().toLowerCase();
     if(!candidates.has(normalized))throw Error("REFERENCE_MATCH_AMBIGUOUS");
     found.add(normalized);
    }
    return found;
   },
  };
  return await auditMediaInventory(mediaRoot(),reader,{limit,explicitRoot:Boolean(process.env.DRVO_MEDIA_STORAGE_DIR)});
 }finally{await pool.close().catch(()=>{});}
}


// Dedicated, bounded SQL metadata query; no network or filesystem writes.
export async function collectMediaIntegrity(limit=INTEGRITY_LIMIT){
 if(!Number.isInteger(limit)||limit<1||limit>INTEGRITY_LIMIT)throw Error("INVALID_INTEGRITY_SCOPE");
 const pool=new sql.ConnectionPool({...toMssqlConfig(getDbConfig()),connectionTimeout:5000,requestTimeout:8000,pool:{min:0,max:1,idleTimeoutMillis:1000}});
 try{
  await pool.connect();
  return await auditMediaIntegrity(mediaRoot(),{
   async listReferences(n){
    const result=await pool.request().input("limit",sql.Int,n).query<{MediaStorageKey:string;MediaStorageBackend:string|null;MediaSizeBytes:number|null;Digest:string|null;Shared:number}>(`
     SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
     WITH Candidate AS (
       SELECT TOP(@limit) MessageID,MediaStorageKey,MediaStorageBackend,MediaSizeBytes,MediaSha256
       FROM dbo.TblMessage WHERE MediaStorageKey IS NOT NULL ORDER BY MessageID
     )
     SELECT c.MediaStorageKey,c.MediaStorageBackend,TRY_CONVERT(int,c.MediaSizeBytes) MediaSizeBytes,
       LOWER(CONVERT(varchar(64),c.MediaSha256,2)) Digest,
       CASE WHEN EXISTS(SELECT 1 FROM dbo.TblMessage m WHERE m.MediaStorageKey=c.MediaStorageKey AND m.MessageID<>c.MessageID) THEN 1 ELSE 0 END Shared
     FROM Candidate c ORDER BY c.MessageID OPTION(MAXDOP 1)`);
    return result.recordset.map(r=>({key:r.MediaStorageKey,backend:r.MediaStorageBackend,declaredBytes:r.MediaSizeBytes,sha256:r.Digest,shared:r.Shared!==0} satisfies IntegrityReference));
   }
  },{limit});
 }finally{await pool.close().catch(()=>{});}
}
