// One scoped operator recovery of the exact previously observed terminal socket.
// Never unlink, re-pair, clear auth, send a message, or restart the bot service.
import sql from "mssql";
const keep="C9413A3E-DC87-4A70-BC6E-D00D76F9066B";
if(process.env.DB_NAME?.toUpperCase()!=="DRVOWA"||process.getuid()!==0)throw Error("WRONG_SCOPE");
const base=process.env.WHATSAPP_RUNTIME_BASE_URL?.trim()?.replace(/\/+$/,""),token=process.env.DRVOWA_RUNTIME_TOKEN?.trim();
if(!base||!token)throw Error("RUNTIME_CONFIG");
const pool=await new sql.ConnectionPool({server:process.env.DB_SERVER,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,options:{encrypt:process.env.DB_ENCRYPT!=="false",trustServerCertificate:process.env.DB_TRUST_SERVER_CERTIFICATE==="true"},requestTimeout:15000}).connect();
const rows=async()=>(await pool.request().input("keep",sql.UniqueIdentifier,keep).query("SELECT ExternalAccountKey,RuntimeEngine,Status FROM dbo.TblChannelConnection WHERE BusinessID=@keep AND Channel='WHATSAPP'")).recordset;
const code=x=>typeof x==="string"&&/^[A-Z][A-Z0-9_]{0,63}$/.test(x)?x:typeof x==="number"&&Number.isInteger(x)?x:null;
const report=(tag,v)=>console.log(tag,JSON.stringify({state:code(v.state),ready:v.ready===true,qrAvailable:v.qrAvailable===true,engine:code(v.runtimeEngine),disconnect:code(v.lastDisconnectCode),error:code(v.lastErrorCode),recovery:code(v.socketRecovery?.action)}));
try{
 const found=await rows();
 if(found.length!==1||found[0].RuntimeEngine!=="BAILEYS_V7"||typeof found[0].ExternalAccountKey!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(found[0].ExternalAccountKey))throw Error("CUT_SCOPE");
 const row=found[0];
 const api=async(action,body)=>{const res=await fetch(base+"/api/accounts/"+encodeURIComponent(row.ExternalAccountKey)+"/"+action,{method:body===undefined?"GET":"POST",headers:{Authorization:"Bearer "+token,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"error",signal:AbortSignal.timeout(35000)});const j=await res.json();if(!res.ok||j.success!==true||!j.status)throw Error("RUNTIME_"+action.toUpperCase()+"_HTTP_"+res.status);if(j.status.runtimeEngine!=="BAILEYS_V7")throw Error("ENGINE_CHANGED");return j.status;};
 let v=await api("status");report("CUT_BEFORE",v);
 if(v.ready===true&&v.state==="READY"){console.log("CUT_ALREADY_READY_NO_MUTATION");}
 else if(row.Status!=="ERROR"||v.state!=="ERROR"||v.qrAvailable||v.lastDisconnectCode!==405||v.lastErrorCode!=="OPERATOR_REVIEW"||v.socketRecovery?.action!=="OPERATOR_REVIEW"||v.lastDisconnectAt!=="2026-12-05T22:40:13.349Z"){console.log("CUT_CHANGED_OR_OPERATOR_REPAIR_REQUIRED_NO_MUTATION");process.exitCode=2;}
 else {
  const fresh=await rows();if(fresh.length!==1||fresh[0].ExternalAccountKey!==row.ExternalAccountKey||fresh[0].RuntimeEngine!=="BAILEYS_V7"||fresh[0].Status!=="ERROR")throw Error("CUT_CHANGED");
  v=await api("status");if(v.state!=="ERROR"||v.lastDisconnectCode!==405||v.lastDisconnectAt!=="2026-12-05T22:40:13.349Z"||v.qrAvailable||v.ready)throw Error("RUNTIME_CHANGED");
  const stopped=await api("stop",{});report("CUT_SOCKET_STOP",stopped);if(stopped.state!=="STOPPED"||stopped.ready||stopped.qrAvailable)throw Error("STOP_NOT_CONFIRMED");
  v=await api("start",{runtimeEngine:"BAILEYS_V7",rePair:false});report("CUT_SOCKET_START",v);
  const deadline=Date.now()+60000;
  while(!v.ready&&!v.qrAvailable&&!["LOGGED_OUT","ERROR","STOPPED"].includes(v.state)&&Date.now()<deadline){await new Promise(r=>setTimeout(r,3000));v=await api("status");}
  if(v.ready&&v.state==="READY"){await new Promise(r=>setTimeout(r,10000));v=await api("status");}
  report("CUT_AFTER",v);
  if(v.ready&&v.state==="READY")console.log("CUT_READY_VERIFIED_NO_TEST_MESSAGE");
  else {console.log("CUT_NOT_READY_NO_ADDITIONAL_RETRY");process.exitCode=2;}
 }
}finally{await pool.close();}
