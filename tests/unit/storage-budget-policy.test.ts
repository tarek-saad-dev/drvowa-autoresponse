import {describe,it,expect} from "vitest";
import {evaluateStorageBudget} from "@/modules/messaging/storage-budget-policy";
const G=1024**3;
const base={textBytes:0,declaredMediaBytes:G,mediaUnknownSizeRows:0,expiredTextBytes:0,expiredDeclaredMediaBytes:G/2,expiredMediaUnknownSizeRows:0};
describe("storage budget planning",()=>{
 it("classifies exact thresholds and hypothetical retention separately",()=>{
  for(const [ratio,state] of [[0.79,"BELOW_WARNING"],[0.8,"WARNING"],[0.95,"CRITICAL"],[1,"AT_OR_ABOVE_LIMIT"],[1.5,"AT_OR_ABOVE_LIMIT"]] as const){
   const n=Math.ceil(ratio*G);
   const r=evaluateStorageBudget({...base,declaredMediaBytes:n,expiredDeclaredMediaBytes:0},1);
   expect(r.current.state).toBe(state);
  }
  const r=evaluateStorageBudget(base,1);expect(r.current.state).toBe("AT_OR_ABOVE_LIMIT");expect(r.hypothetical.knownBytes).toBe(G/2);
 });
 it("never treats unknown media sizes as available capacity",()=>{
  expect(evaluateStorageBudget({...base,declaredMediaBytes:G/2,mediaUnknownSizeRows:1,expiredDeclaredMediaBytes:0},1).current.state).toBe("UNKNOWN");
  expect(evaluateStorageBudget({...base,mediaUnknownSizeRows:1},1).current.state).toBe("AT_OR_ABOVE_LIMIT");
 });
 it("rejects impossible or nonfinite measurements and unsupported budgets",()=>{
  expect(()=>evaluateStorageBudget({...base,expiredDeclaredMediaBytes:G+1},1)).toThrow();
  expect(()=>evaluateStorageBudget({...base,mediaUnknownSizeRows:NaN},1)).toThrow();
  expect(()=>evaluateStorageBudget(base,0)).toThrow();
 });
});
