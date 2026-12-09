// Operator-only check; reports aggregate status without identifiers or credentials.
import sql from "mssql";
import { readRecoveryEvidence, targetFingerprint, schemaFingerprint } from "./recovery-evidence.mjs";
import { readChainCatalogue, catalogueBaseline, evaluateChain } from "./recovery-chain.mjs";
let pool;
try {
  const chainMode = process.argv[2] === "--chain";
  if (process.argv.length !== (chainMode ? 3 : 2)) throw Error("INVALID_MODE");
  const env = process.env;
  const target = targetFingerprint(env);
  if (!env.DB_USER || !env.DB_PASSWORD) throw Error("SQL_UNAVAILABLE");
  const bool = (v, fallback) => v == null ? fallback : ["true","1","yes"].includes(v.toLowerCase());
  pool = await new sql.ConnectionPool({
    server:env.DB_SERVER, port:Number(env.DB_PORT), database:env.DB_NAME,
    user:env.DB_USER,password:env.DB_PASSWORD,
    options:{encrypt:bool(env.DB_ENCRYPT,true),trustServerCertificate:bool(env.DB_TRUST_SERVER_CERTIFICATE,false)},
    connectionTimeout:5000,requestTimeout:5000,pool:{min:0,max:1,idleTimeoutMillis:1000}
  }).connect();
  if (chainMode) {
    const record = readChainCatalogue();
    const baseline = catalogueBaseline(record,target);
    const identityQuery = `SELECT s.recovery_model_desc recovery,
      LOWER(CONVERT(varchar(36),d.database_guid)) databaseGuid,
      LOWER(CONVERT(varchar(36),d.recovery_fork_guid)) fork,
      CONVERT(varchar(25),d.last_log_backup_lsn) nextLogLsn,
      TRY_CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) major
      FROM sys.database_recovery_status d JOIN sys.databases s ON s.database_id=d.database_id WHERE d.database_id=DB_ID()`;
    const identity=(await pool.request().query(identityQuery)).recordset[0];
    // last_valid_restore_time is SQL Server 2022+; never infer from backup finish.
    if(!identity||identity.major<16)throw Error("SQL_CHAIN_METADATA_UNAVAILABLE");
    const history=await pool.request().input("baseline",sql.UniqueIdentifier,baseline).input("dbGuid",sql.UniqueIdentifier,identity.databaseGuid).query(`
      SELECT TOP (2050) LOWER(CONVERT(varchar(36),backup_set_uuid)) backupUuid,
        type, CONVERT(varchar(25),first_lsn) firstLsn, CONVERT(varchar(25),last_lsn) lastLsn,
        LOWER(CONVERT(varchar(36),database_guid)) databaseGuid,
        LOWER(CONVERT(varchar(36),first_recovery_fork_guid)) firstFork,
        LOWER(CONVERT(varchar(36),last_recovery_fork_guid)) lastFork,
        is_damaged damaged, has_backup_checksums checksum, is_copy_only copyOnly,
        has_incomplete_metadata incomplete, has_bulk_logged_data bulkLogged,
        DATEDIFF_BIG(second,backup_finish_date,GETDATE()) finishAgeSeconds,
        DATEDIFF_BIG(second,last_valid_restore_time,GETDATE()) restoreAgeSeconds
      FROM msdb.dbo.backupset
      WHERE database_guid=@dbGuid AND (backup_set_uuid=@baseline OR
        (type='L' AND is_copy_only=0 AND last_lsn >
          (SELECT last_lsn FROM msdb.dbo.backupset WHERE backup_set_uuid=@baseline AND database_guid=@dbGuid)))
      ORDER BY first_lsn,last_lsn,backup_set_id`);
    const after=(await pool.request().query(identityQuery)).recordset[0];
    if(!after||JSON.stringify(identity)!==JSON.stringify(after))throw Error("CHAIN_CHANGED_DURING_SAMPLE");
    const rows=history.recordset.map(r=>({...r,
      finishAgeSeconds:r.finishAgeSeconds==null?null:Number(r.finishAgeSeconds),
      restoreAgeSeconds:r.restoreAgeSeconds==null?null:Number(r.restoreAgeSeconds)}));
    const report=evaluateChain(record,target,identity,rows);
    console.log(JSON.stringify({scope:"SQL log continuity and operator-attested offsite receipts; not restore proof",...report}));
    if(report.status!=="CHAIN_ATTESTED")process.exitCode=2;
  } else {
    const {recordset} = await pool.request().query("SELECT Version, Name FROM dbo.TblSchemaMigration");
    const report = readRecoveryEvidence(target,schemaFingerprint(recordset));
    console.log(JSON.stringify({scope:"production SQL/media operator attestation",...report}));
    if(report.status!=="SQL_MEDIA_ATTESTED")process.exitCode=2;
  }
} catch {
  console.error(JSON.stringify({status:"BLOCKED",code:"RECOVERY_CHECK_UNAVAILABLE",fullDisasterRecovery:false}));
  process.exitCode=2;
} finally { if(pool) await pool.close().catch(()=>{}); }
