import sql from "mssql";
import { getDbConfig,toMssqlConfig } from "@/lib/db/config";
import { mediaRoot } from "./media-storage";
import { auditMediaInventory,type MediaInventoryReader,AUDIT_LIMIT } from "./media-inventory";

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
