import {collectMediaInventory,collectMediaIntegrity} from "../src/modules/messaging/media-inventory-db";
async function main(){
 if(process.argv.length===3&&process.argv[2]==="--integrity"){
  const r=await collectMediaIntegrity();console.log(JSON.stringify({...r,sampledAtUtc:new Date().toISOString(),advisory:"Non-atomic sample only; no deletion authorization or full recovery proof."}));
  if(r.rootState!=="AVAILABLE"||r.sampledRows!==r.verifiedRows||r.referenceSampleTruncated)process.exitCode=2;
  return;
 }
 if(process.argv.length!==2)throw Error("READ_ONLY_AUDIT_NO_ARGUMENTS");
 const r=await collectMediaInventory();
 console.log(JSON.stringify({mode:"READ_ONLY_SAMPLE",sampledAtUtc:new Date().toISOString(),...r,
  advisory:"Non-atomic sample; unreferenced is not deletion authorization. No file-content or checksum verification."}));
 if(r.rootState!=="AVAILABLE"||r.missingReferences||r.invalidReferences||r.unsafeReferences||r.unreadableReferences||r.sizeMismatchReferences||r.unreadableEntries||r.unreferencedFiles||r.olderStageDirectories||r.unexpectedEntries||r.legacyTemporaryFiles||!r.rootConfigured||r.referenceSampleTruncated||r.directorySampleTruncated)process.exitCode=2;
}
main().catch(()=>{console.error("[media-inventory] AUDIT_UNAVAILABLE");process.exitCode=2;});
