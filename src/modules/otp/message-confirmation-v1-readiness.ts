import {getDbConfig,sql,withTransaction,type TransactionClient} from "@/lib/db";
import {readV1RuntimeConfigBits} from "./message-confirmation-v1-config";

export type CutV1Readiness={
 v1FlagEnabled:boolean;requiredScopeConfigComplete:boolean;exactTableExists:boolean;activePendingOrConfirmed:boolean;
};
type Metadata={databaseMatches:boolean;exactTableExists:boolean;absenceProvable:boolean;conflictingObject:boolean};
const unavailable=()=>new Error("CUT_V1_READINESS_UNAVAILABLE");
const metadataSql=`
  DECLARE @named INT=OBJECT_ID(N'dbo.TblCutClubMessageConfirmation');
  DECLARE @table INT=OBJECT_ID(N'dbo.TblCutClubMessageConfirmation',N'U');
  SELECT
   CAST(CASE WHEN DB_NAME() COLLATE Latin1_General_100_BIN2=@database COLLATE Latin1_General_100_BIN2 THEN 1 ELSE 0 END AS bit) AS databaseMatches,
   CAST(CASE WHEN @table IS NOT NULL AND EXISTS(
     SELECT 1 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
     WHERE t.object_id=@table AND t.name COLLATE Latin1_General_100_BIN2=N'TblCutClubMessageConfirmation'
       AND s.name COLLATE Latin1_General_100_BIN2=N'dbo') THEN 1 ELSE 0 END AS bit) AS exactTableExists,
   CAST(CASE WHEN HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'VIEW DEFINITION')=1 OR IS_ROLEMEMBER(N'db_owner')=1 THEN 1 ELSE 0 END AS bit) AS absenceProvable,
   CAST(CASE WHEN @named IS NOT NULL AND (@table IS NULL OR NOT EXISTS(
     SELECT 1 FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
     WHERE t.object_id=@table AND t.name COLLATE Latin1_General_100_BIN2=N'TblCutClubMessageConfirmation'
       AND s.name COLLATE Latin1_General_100_BIN2=N'dbo')) THEN 1 ELSE 0 END AS bit) AS conflictingObject;
`;
const activeSql=`SELECT CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.TblCutClubMessageConfirmation
 WHERE Status IN ('PENDING','CONFIRMED') AND ExpiresAtUtc>SYSUTCDATETIME()) THEN 1 ELSE 0 END AS bit) AS activePendingOrConfirmed`;
async function metadata(tx:TransactionClient,database:string):Promise<Metadata>{
 const r=await tx.query<Metadata>(metadataSql,[{name:"database",type:sql.NVarChar(128),value:database}]);
 const row=r.recordset[0];
 if(r.recordset.length!==1||!row||[row.databaseMatches,row.exactTableExists,row.absenceProvable,row.conflictingObject].some(v=>typeof v!=="boolean")||
  !row.databaseMatches||row.conflictingObject||(!row.exactTableExists&&!row.absenceProvable))throw unavailable();
 return row;
}
/** In-process effective V1 flag/scope syntax and metadata receipt. Fixed read-only
 * SQL, no arbitrary inputs, no counts, IDs, raw config, errors or records emitted.
 * Shared transaction pool is the exact one real V1 start/inbound/consume uses.
 * Absence is not inferred without approved metadata visibility. */
export async function readCutV1Readiness():Promise<CutV1Readiness>{
 const config=readV1RuntimeConfigBits(process.env);
 const database=getDbConfig().database; // never return or log name/credentials
 if(typeof database!=="string"||!database||database.length>128)throw unavailable();
 return withTransaction(async tx=>{
  const before=await metadata(tx,database);
  let activePendingOrConfirmed=false;
  if(before.exactTableExists){
   const result=await tx.query<{activePendingOrConfirmed:boolean}>(activeSql);
   if(result.recordset.length!==1||typeof result.recordset[0]?.activePendingOrConfirmed!=="boolean")throw unavailable();
   activePendingOrConfirmed=result.recordset[0].activePendingOrConfirmed;
  }
  const after=await metadata(tx,database);
  if(after.exactTableExists!==before.exactTableExists||after.absenceProvable!==before.absenceProvable)throw unavailable();
  return {...config,exactTableExists:after.exactTableExists,activePendingOrConfirmed};
 });
}
