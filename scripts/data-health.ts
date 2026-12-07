// Operator-only CLI; no data mutation. Exit nonzero on missing/stale evidence.
import { reportDataHealth } from "../src/modules/reliability/data-health";
reportDataHealth().then(r=>{if(r.status==="CRITICAL"||r.status==="UNKNOWN")process.exitCode=2;}).catch(()=>{console.error("[data-health] CHECK_UNAVAILABLE");process.exitCode=2;});
