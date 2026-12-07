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
