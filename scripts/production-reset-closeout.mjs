// Final read-only production inspection + exact-content temporary script cleanup.
// No database changes, no service restart, no automatic financial exclusions.
import sql from "mssql";
import {lstat,realpath,readFile,unlink,readdir} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
const APP="/home/drvowa/app",KEEP="C9413A3E-DC87-4A70-BC6E-D00D76F9066B",SUB="8E00FB21-5601-42B4-A515-687A686E40CE";
if(process.getuid()!==0||process.cwd()!==APP||await realpath(APP)!==APP||process.env.DB_NAME?.toUpperCase()!=="DRVOWA"||process.argv.length!==3||process.argv[2]!=="--verify-and-clean-temp")throw Error("CLOSEOUT_SCOPE");
const git=(...args)=>execFileSync("git",["-C",APP,...args],{maxBuffer:4*1024*1024});
const system=(...args)=>execFileSync("systemctl",args,{encoding:"utf8"}).trim();
const emit=(k,v)=>console.log(k,JSON.stringify(v));
const manifest="/root/drvowa-reset-manifests/reset-2026-11-27T19-27-20.215Z.json";
const ms=await lstat(manifest);if(!ms.isFile()||ms.uid!==0||(ms.mode&0o077))throw Error("MANIFEST_PERMISSIONS");
const m=JSON.parse(await readFile(manifest,"utf8"));
if(m.scope!=="DRVOWA"||m.protectedBusiness!==KEEP||m.protectedSubscription!==SUB||m.runtimeAccounts?.length!==6||m.mediaKeys?.length!==92||m.externalEvents?.length!==4||m.mediaKeys.some(k=>!/^[0-9a-f]{64}$/.test(k))||m.runtimeAccounts.some(a=>!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(a.ExternalAccountKey)))throw Error("MANIFEST_SCOPE");
const pool=await new sql.ConnectionPool({server:process.env.DB_SERVER,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,options:{encrypt:process.env.DB_ENCRYPT!=="false",trustServerCertificate:process.env.DB_TRUST_SERVER_CERTIFICATE==="true"},requestTimeout:30000}).connect();
const q=async(s)=>(await pool.request().input("keep",sql.UniqueIdentifier,KEEP).input("sub",sql.UniqueIdentifier,SUB).query(s)).recordset;
let blockers=[];
try{
 const states={};
 for(const name of ["drvowa.service","drvowa-ai-worker.service","drvowa-financial-worker.service","whatsapp-bot.service","drvowa-financial-reconcile.timer"]){states[name]=system("show",name,"-p","ActiveState","--value");if(states[name]!=="active")blockers.push(name+"_NOT_ACTIVE");}
 emit("SERVICES",states);
 const health=await fetch("http://127.0.0.1:3100/api/health?ready=1",{redirect:"error",signal:AbortSignal.timeout(10000)});const body=await health.json();
 if(!health.ok||body.status!=="ok"||body.database!=="up")throw Error("HEALTH_FAILED");
 emit("HEALTH",{status:body.status,database:body.database});
 const rows=await q(`SELECT
 (SELECT COUNT(*) FROM dbo.TblBusiness) Businesses,
 (SELECT COUNT(*) FROM dbo.TblUser) Users,
 (SELECT COUNT(*) FROM dbo.TblBusiness WHERE Slug LIKE 'privacy-smoke-%') SyntheticBusinesses,
 (SELECT COUNT(*) FROM dbo.TblSubscription s JOIN dbo.TblPlan p ON p.PlanID=s.PlanID WHERE s.BusinessID=@keep AND s.SubscriptionID=@sub AND s.Status='ACTIVE' AND p.Code='PRIVATE_UNLIMITED' AND s.PeriodEndUtc IS NULL) ProtectedUnlimited,
 (SELECT COUNT(*) FROM dbo.TblMessage WHERE BusinessID=@keep) CutMessages,
 (SELECT COUNT(*) FROM dbo.TblContact WHERE BusinessID=@keep) CutContacts,
 (SELECT COUNT(*) FROM dbo.TblWhatsAppMediaPurge WHERE DeletedAtUtc IS NULL) PendingPrivacyFiles,
 (SELECT COUNT(*) FROM dbo.TblWhatsAppWorkspaceReset WHERE BusinessID=@keep) CutResetRows,
 (SELECT COUNT(*) FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@keep AND AutomaticEnabledAtUtc IS NOT NULL) CutAutomaticRetention`);
 emit("DATA_STATUS",rows[0]);
 if(rows[0].ProtectedUnlimited!==1||rows[0].SyntheticBusinesses!==0)throw Error("PROTECTED_DATA_OR_FIXTURE_CHECK");
 if(rows[0].CutResetRows||rows[0].CutAutomaticRetention)blockers.push("CUT_PRIVACY_OWNER_SETTINGS_CHANGED_REVIEW");
 const channels=await q("SELECT ExternalAccountKey,RuntimeEngine,Status FROM dbo.TblChannelConnection WHERE BusinessID=@keep AND Channel='WHATSAPP' AND Status='ACTIVE'");
 if(channels.length!==1||channels[0].RuntimeEngine!=="BAILEYS_V7"||!channels[0].ExternalAccountKey)throw Error("CUT_CHANNEL");
 const base=process.env.WHATSAPP_RUNTIME_BASE_URL?.trim()?.replace(/\/+$/,""),token=process.env.DRVOWA_RUNTIME_TOKEN?.trim();
 if(!base||!token)throw Error("RUNTIME_CONFIG");
 const status=async k=>{const r=await fetch(base+"/api/accounts/"+encodeURIComponent(k)+"/status",{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(10000)});const b=await r.json();if(!r.ok||b.success!==true||!b.status)throw Error("RUNTIME_STATUS");return b.status;};
 const live=await status(channels[0].ExternalAccountKey);
 emit("CUT_RUNTIME",{state:live.state,ready:live.ready,runtimeEngine:live.runtimeEngine});
 if(!live.ready||live.runtimeEngine!=="BAILEYS_V7")blockers.push("CUT_RUNTIME_NOT_READY");
 let stopped=0;for(const a of m.runtimeAccounts){if(a.ExternalAccountKey.toLowerCase()===channels[0].ExternalAccountKey.toLowerCase())throw Error("RUNTIME_SCOPE_COLLISION");const b=await status(a.ExternalAccountKey);if(b.state==="STOPPED"&&!b.ready)stopped++;}
 emit("OLD_RUNTIMES",{stopped,expected:6});if(stopped!==6)blockers.push("OLD_RUNTIME_REVIEW");
 const root=join(APP,"data","whatsapp-media");if(await realpath(root)!==root)throw Error("MEDIA_ROOT");
 let oldFiles=0;for(const key of m.mediaKeys){try{await lstat(join(root,key));oldFiles++;}catch(e){if(e.code!=="ENOENT")throw e;}}
 emit("OLD_MEDIA",{present:oldFiles,expectedAbsent:92});if(oldFiles)blockers.push("OLD_MEDIA_REVIEW");
 const flags={};
 for(const name of ["drvowa.service","drvowa-ai-worker.service"]){const pid=Number(system("show",name,"-p","MainPID","--value"));if(pid<2)throw Error("SERVICE_PID");const raw=(await readFile("/proc/"+pid+"/environ","utf8")).split("\0");const wanted=["DRVO_MEDIA_STORAGE_DIR="+root,"DRVO_PRIVACY_RESET_CLEANUP_ENABLED=true","DRVO_PRIVACY_RETENTION_ENABLED=true"];flags[name]=wanted.every(k=>raw.includes(k));if(!flags[name])blockers.push("PRIVACY_FLAGS_"+name);}
 emit("PRIVACY_FLAGS_VERIFIED",flags);
 const fin=await q("SELECT TOP(1) RunID,Status,StartedAtUtc,CompletedAtUtc,EventsRead,ErrorCode FROM dbo.TblSaasFinancialReconciliationRun WHERE SourceKey='drvo-autorespond' ORDER BY StartedAtUtc DESC,RunID DESC");
 emit("LATEST_FINANCIAL_SCAN",fin[0]??null);
 // A successful full audit is necessary but not sufficient for historical Hub settlement.
 blockers.push("HISTORICAL_HUB_SETTLEMENT_NOT_VERIFIED");
 const jobs=await q("SELECT Status,COUNT(*) N FROM dbo.TblAiReplyJob WHERE BusinessID=@keep AND Status NOT IN ('SENT','SKIPPED','FAILED','COALESCED') GROUP BY Status");emit("CUT_UNFINISHED_AI_JOBS",jobs);
 // Exact known names, exact Git content, non-tracked regular root-owned files only.
 // Preserve any changed/unrecognized file and all manifests.
 const known={
 ".production-clean-reset-preview.mjs":["c0bdffe"],
 ".production-clean-reset-rehearsal.mjs":["dfa0c891b45da401184304f9c4cb435b72b3fcfc"],
 ".production-clean-reset-apply.mjs":["fe287bff516614f21120314525b1145d985bfd9a"],
 ".production-clean-reset-orphans.mjs":["4f3a4e0d37637c661fc94665b2c118a043f04eec"],
 ".production-clean-reset-users-auth.mjs":["c38ef0680cb72e3b000ac87a87c40e5d342fde44","df2025c872d8f2c9d09bfe73faffd9f4e156b858"],
 ".production-privacy-smoke.mjs":["77db6982cc6127d51103f7c2bc4b7508aca68880"],
 ".production-privacy-retention-smoke.mjs":["4154c7dee1e6085cb10590dfae3a5f63ab0778f7"]
 };
 const procArgs=[];
 for(const p of await readdir("/proc"))if(/^\d+$/.test(p)){try{procArgs.push((await readFile("/proc/"+p+"/cmdline","utf8")).split("\0"));}catch(e){if(!["ENOENT","ESRCH","EACCES","EPERM"].includes(e.code))throw e;}}
 let removed=0,bytes=0;const skipped=[];
 for(const [name,refs] of Object.entries(known)){
  const target=join(APP,name);let st;try{st=await lstat(target);}catch(e){if(e.code==="ENOENT")continue;throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==0||await realpath(target)!==target||git("ls-files","--",name).length||procArgs.some(args=>args.some(a=>a===name||a===target||a==="./"+name))){skipped.push(name);continue;}
  const content=await readFile(target),repoPath="scripts/"+name.slice(1);
  let match=false;for(const ref of refs){try{if(content.equals(git("show",ref+":"+repoPath)))match=true;}catch{}}
  if(!match){skipped.push(name);continue;}
  const now=await lstat(target);if(now.ino!==st.ino||now.dev!==st.dev||now.mtimeMs!==st.mtimeMs||now.size!==st.size){skipped.push(name);continue;}
  await unlink(target);removed++;bytes+=st.size;
 }
 emit("TEMP_SCRIPT_CLEANUP",{removed,bytes,skipped});if(skipped.length)blockers.push("UNRECOGNIZED_TEMP_FILES_RETAINED");
 emit("REMAINING_BLOCKERS",blockers);
 console.log("PRODUCTION_CLOSEOUT_INSPECTION_COMPLETE");
}finally{await pool.close();}
