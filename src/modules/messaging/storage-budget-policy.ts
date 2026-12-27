// Pure storage-budget planning. No entitlement, billing, storage write or deletion.
export const STORAGE_BUDGET_GIB=[1,5,10,25,50] as const;
const GiB=1024**3;
export type StorageBudgetInput={
 textBytes:number;declaredMediaBytes:number;mediaUnknownSizeRows:number;
 expiredTextBytes:number;expiredDeclaredMediaBytes:number;expiredMediaUnknownSizeRows:number;
};
export function evaluateStorageBudget(input:StorageBudgetInput,budgetGiB:number){
 if(!STORAGE_BUDGET_GIB.some(n=>n===budgetGiB))throw Error("INVALID_STORAGE_BUDGET");
 for(const value of Object.values(input))if(!Number.isSafeInteger(value)||value<0)throw Error("INVALID_STORAGE_MEASUREMENT");
 if(input.expiredTextBytes>input.textBytes||input.expiredDeclaredMediaBytes>input.declaredMediaBytes||input.expiredMediaUnknownSizeRows>input.mediaUnknownSizeRows)throw Error("INVALID_STORAGE_MEASUREMENT");
 const budgetBytes=budgetGiB*GiB;
 const knownBytes=input.textBytes+input.declaredMediaBytes;
 const projectedKnownBytes=knownBytes-input.expiredTextBytes-input.expiredDeclaredMediaBytes;
 if(!Number.isSafeInteger(knownBytes))throw Error("INVALID_STORAGE_MEASUREMENT");
 function classify(bytes:number,unknownSizes:number){
  const ratio=bytes/budgetBytes;
  // Unknown sizes are never considered free capacity. Even complete metadata
  // is logical content only, not verified disk usage or a real entitlement.
  const state:"AT_OR_ABOVE_LIMIT"|"CRITICAL"|"WARNING"|"UNKNOWN"|"BELOW_WARNING"=ratio>=1?"AT_OR_ABOVE_LIMIT":ratio>=0.95?"CRITICAL":ratio>=0.8?"WARNING":unknownSizes>0?"UNKNOWN":"BELOW_WARNING";
  return {knownBytes:bytes,unknownSizes,ratio,state,knownHeadroomBytes:Math.max(0,budgetBytes-bytes)};
 }
 return {budgetBytes,current:classify(knownBytes,input.mediaUnknownSizeRows),
  hypothetical:classify(projectedKnownBytes,input.mediaUnknownSizeRows-input.expiredMediaUnknownSizeRows)};
}


// Non-atomic advisory projection; in-flight media can already be reflected
// in the SQL sample. Never turn this into admission or guaranteed headroom.
export function projectStorageWithUploads(input:{knownBytes:number;reservedBytes:number;mediaUnknownSizeRows:number;pendingPurgeRows:number;budgetGiB:number|null}){
 const {knownBytes,reservedBytes,mediaUnknownSizeRows,pendingPurgeRows,budgetGiB}=input;
 for(const n of [knownBytes,reservedBytes,mediaUnknownSizeRows,pendingPurgeRows])if(!Number.isSafeInteger(n)||n<0)throw Error("INVALID_STORAGE_MEASUREMENT");
 if(budgetGiB!==null&&!STORAGE_BUDGET_GIB.some(n=>n===budgetGiB))throw Error("INVALID_STORAGE_BUDGET");
 const projectedKnownBytes=knownBytes+reservedBytes;
 if(!Number.isSafeInteger(projectedKnownBytes))throw Error("INVALID_STORAGE_MEASUREMENT");
 const budgetBytes=budgetGiB===null?null:budgetGiB*GiB;
 const remainingKnownBytes=budgetBytes===null?null:Math.max(0,budgetBytes-projectedKnownBytes);
 const unknown=mediaUnknownSizeRows>0||pendingPurgeRows>0;
 return {projectedKnownBytes,budgetBytes,estimatedHeadroomBytes:unknown?null:remainingKnownBytes,
  ratio:budgetBytes===null?null:projectedKnownBytes/budgetBytes,
  state:budgetBytes===null?"UNCONFIGURED" as const:projectedKnownBytes>=budgetBytes?"AT_OR_ABOVE_LIMIT" as const:unknown?"UNKNOWN" as const:projectedKnownBytes>=budgetBytes*.95?"CRITICAL" as const:projectedKnownBytes>=budgetBytes*.8?"WARNING" as const:"BELOW_WARNING" as const,
  scope:"NON_ATOMIC_LOGICAL_PLUS_CURRENT_PROCESS" as const,guaranteedHeadroom:false as const,enforced:false as const};
}
