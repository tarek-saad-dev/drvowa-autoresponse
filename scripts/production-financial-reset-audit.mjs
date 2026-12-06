// Read-only operator audit: compare the exact historical reset manifest to the
// latest reconciliation observation. Never suppress findings or mutate records.
import sql from "mssql";
import {readFile,lstat} from "node:fs/promises";
const source="drvo-autorespond",manifest="/root/drvowa-reset-manifests/reset-2026-11-27T19-27-20.215Z.json";
if(process.getuid()!==0||process.env.DB_NAME?.toUpperCase()!=="DRVOWA")throw Error("ROOT_DRVOWA_REQUIRED");
const st=await lstat(manifest);if(!st.isFile()||st.uid!==0||(st.mode&0o077))throw Error("MANIFEST_PERMISSIONS");
const m=JSON.parse(await readFile(manifest,"utf8"));
if(m.scope!=="DRVOWA"||m.protectedBusiness!=="C9413A3E-DC87-4A70-BC6E-D00D76F9066B"||!Array.isArray(m.externalEvents)||m.externalEvents.length!==4)throw Error("MANIFEST_SCOPE");
const ids=new Set(m.externalEvents.map(e=>{if(e.SourceKey!==source||typeof e.EventID!=="string"||!/^autorespond:payment\.(confirmed|refunded):[0-9a-f-]{36}$/i.test(e.EventID))throw Error("MANIFEST_EVENT");return e.EventID;}));
if(ids.size!==4)throw Error("DUPLICATE_MANIFEST_EVENT");
const pool=await new sql.ConnectionPool({server:process.env.DB_SERVER,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,options:{encrypt:process.env.DB_ENCRYPT!=="false",trustServerCertificate:process.env.DB_TRUST_SERVER_CERTIFICATE==="true"},requestTimeout:30000}).connect();
const req=()=>pool.request().input("source",sql.NVarChar(100),source);
try{
 let run;
 const deadline=Date.now()+120000;
 // The timer may start a new scan immediately after the manual one. Use the
 // latest recent completed full scan, never a partially traversed observation.
 do {
  run=(await req().query("SELECT TOP(1) RunID,Status,StartedAtUtc,CompletedAtUtc,TraversalComplete,EventsRead,ErrorCode,AcceptedFromUtc,AcceptedBeforeUtc FROM dbo.TblSaasFinancialReconciliationRun WHERE SourceKey=@source AND TraversalComplete=1 AND Status IN ('DISCREPANCIES_OBSERVED','OBSERVED_MATCHES_PROVISIONAL') AND AcceptedFromUtc IS NULL AND AcceptedBeforeUtc IS NULL AND CompletedAtUtc>=DATEADD(minute,-5,SYSUTCDATETIME()) ORDER BY CompletedAtUtc DESC,RunID DESC")).recordset[0];
  if(run||Date.now()>=deadline)break;
  await new Promise(resolve=>setTimeout(resolve,3000));
 }while(true);
 console.log("LATEST_RECONCILIATION",JSON.stringify(run??null));
 if(!run||!run.TraversalComplete||!["DISCREPANCIES_OBSERVED","OBSERVED_MATCHES_PROVISIONAL"].includes(run.Status)||run.AcceptedFromUtc||run.AcceptedBeforeUtc)throw Error("COMPLETE_FULL_SCAN_REQUIRED");
 const eventRows=(await req().input("run",sql.UniqueIdentifier,run.RunID).query("SELECT e.EventID,e.EventType,e.AmountMinor,e.CurrencyCode,e.AcceptedAtUtc FROM dbo.TblSaasFinancialReconciliationObservation o JOIN dbo.TblSaasFinancialReconciliationEvent e ON e.SourceKey=o.SourceKey AND e.EventID=o.EventID WHERE o.SourceKey=@source AND o.RunID=@run")).recordset;
 const findings=(await req().input("run",sql.UniqueIdentifier,run.RunID).query("SELECT c.SubjectKey,c.Code,c.InvestigationState FROM dbo.TblSaasFinancialReconciliationFinding f JOIN dbo.TblSaasFinancialReconciliationCase c ON c.CaseID=f.CaseID WHERE c.SourceKey=@source AND f.RunID=@run")).recordset;
 const matched=eventRows.filter(e=>ids.has(e.EventID));const totals=new Map();
 for(const e of matched){if(!/^\d+$/.test(e.AmountMinor))throw Error("INVALID_AMOUNT");const k=e.CurrencyCode+":"+e.EventType;const t=totals.get(k)??{count:0,minor:0n};t.count++;t.minor+=BigInt(e.AmountMinor);totals.set(k,t);}
 const hist=findings.filter(f=>ids.has(f.SubjectKey)&&["HUB_WITHOUT_ELIGIBLE_APPROVAL","HUB_REFUND_WITHOUT_SOURCE"].includes(f.Code));
 const other=findings.filter(f=>!hist.includes(f));
 const counts=rows=>Object.fromEntries([...new Set(rows.map(x=>x.Code))].map(k=>[k,rows.filter(x=>x.Code===k).length]));
 console.log("MANIFEST_COMPARISON",JSON.stringify({historicalExpected:ids.size,historicalObserved:matched.length,otherObserved:eventRows.length-matched.length,historicalTotals:[...totals].map(([group,v])=>({group,count:v.count,amountMinor:String(v.minor)})),historicalFindings:counts(hist),otherFindings:counts(other),otherFindingCount:other.length}));
 const outbox=(await req().query("SELECT DeliveryState,COUNT(*) N FROM dbo.TblSaasFinancialOutbox WHERE SourceKey=@source GROUP BY DeliveryState")).recordset;
 console.log("CURRENT_OUTBOX",JSON.stringify(outbox));
 console.log("FINANCIAL_AUDIT_READ_ONLY_COMPLETE");
}finally{await pool.close();}
