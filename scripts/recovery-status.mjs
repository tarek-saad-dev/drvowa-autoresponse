// Operator-only check; reports aggregate status without identifiers or credentials.
import sql from "mssql";
import { readRecoveryEvidence, targetFingerprint, schemaFingerprint } from "./recovery-evidence.mjs";
let pool;
try {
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
  const {recordset} = await pool.request().query("SELECT Version, Name FROM dbo.TblSchemaMigration");
  const report = readRecoveryEvidence(target,schemaFingerprint(recordset));
  console.log(JSON.stringify({scope:"production SQL/media operator attestation",...report}));
  if(report.status!=="SQL_MEDIA_ATTESTED")process.exitCode=2;
} catch {
  console.error(JSON.stringify({status:"BLOCKED",code:"RECOVERY_CHECK_UNAVAILABLE",fullDisasterRecovery:false}));
  process.exitCode=2;
} finally { if(pool) await pool.close().catch(()=>{}); }
