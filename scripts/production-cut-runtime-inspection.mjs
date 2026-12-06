// Read-only, no account keys, phone numbers, auth paths, QR, tokens or raw logs.
import sql from "mssql";
const keep="C9413A3E-DC87-4A70-BC6E-D00D76F9066B";
if(process.env.DB_NAME?.toUpperCase()!=="DRVOWA")throw Error("WRONG_DB");
const base=process.env.WHATSAPP_RUNTIME_BASE_URL?.trim()?.replace(/\/+$/,""),token=process.env.DRVOWA_RUNTIME_TOKEN?.trim();
if(!base||!token)throw Error("RUNTIME_CONFIG");
const pool=await new sql.ConnectionPool({server:process.env.DB_SERVER,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,options:{encrypt:process.env.DB_ENCRYPT!=="false",trustServerCertificate:process.env.DB_TRUST_SERVER_CERTIFICATE==="true"},requestTimeout:15000}).connect();
try{
 const rows=(await pool.request().input("keep",sql.UniqueIdentifier,keep).query("SELECT ExternalAccountKey,RuntimeEngine,Status FROM dbo.TblChannelConnection WHERE BusinessID=@keep AND Channel='WHATSAPP'")).recordset;
 const safeEnum=x=>typeof x==="string"&&/^[A-Z][A-Z0-9_]{0,63}$/.test(x)?x:null;
 console.log("CUT_CHANNEL_ROWS",JSON.stringify(rows.map(row=>({status:safeEnum(row.Status),runtimeEngine:safeEnum(row.RuntimeEngine),hasAccountKey:Boolean(row.ExternalAccountKey)}))));
 const candidates=rows.filter(row=>row.RuntimeEngine==="BAILEYS_V7"&&typeof row.ExternalAccountKey==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(row.ExternalAccountKey));
 if(candidates.length!==1){console.log("CUT_SCOPE_REVIEW_REQUIRED");}else{
 const row=candidates[0];
 const r=await fetch(base+"/api/accounts/"+encodeURIComponent(row.ExternalAccountKey)+"/status",{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(10000)});
 const j=await r.json();if(!r.ok||j.success!==true||!j.status)throw Error("RUNTIME_STATUS_FAILED");
 const v=j.status;
 const code=x=>typeof x==="string"&&/^[A-Z][A-Z0-9_]{0,63}$/.test(x)?x:typeof x==="number"&&Number.isInteger(x)?x:null;
 const stamp=x=>typeof x==="string"&&/^\d{4}-\d\d-\d\dT[0-9:.]+Z$/.test(x)?x:null;
 console.log("CUT_DIAGNOSTIC",JSON.stringify({state:code(v.state),ready:v.ready===true,runtimeEngine:code(v.runtimeEngine),qrAvailable:v.qrAvailable===true,lastDisconnectCode:code(v.lastDisconnectCode),lastErrorCode:code(v.lastErrorCode),lastConnectedAt:stamp(v.lastConnectedAt),lastDisconnectAt:stamp(v.lastDisconnectAt),reconnectAttempts:Number.isSafeInteger(v.reconnectAttempts)?v.reconnectAttempts:null,recoveryEligible:typeof v.recoveryEligible==="boolean"?v.recoveryEligible:null,socketRecovery:code(v.socketRecovery?.action),socketAttempts:Number.isSafeInteger(v.socketRecovery?.attempts)?v.socketRecovery.attempts:null}));
 }
 console.log("CUT_INSPECTION_COMPLETE_NO_MUTATIONS");
}finally{await pool.close();}
