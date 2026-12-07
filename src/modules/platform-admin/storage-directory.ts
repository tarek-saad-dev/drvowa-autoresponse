import {query,sql} from "@/lib/db";
import {z} from "zod";
import {STORAGE_BUDGET_GIB} from "@/modules/messaging/storage-budget-policy";
const PAGE_SIZE=25;
export type StorageDirectoryItem={businessId:string;name:string;slug:string;budgetGiB:number|null};
export async function listStorageDirectory(input:{search?:string;after?:string}={}){
 const search=(input.search??"").trim().slice(0,100);
 const after=z.string().uuid().optional().parse(input.after);
 // Directory reads only business/preference metadata, never message aggregates.
 const r=await query<{BusinessID:string;Name:string;Slug:string;StorageBudgetGiB:number|null}>(`
 SELECT TOP(26) b.BusinessID,b.Name,b.Slug,p.StorageBudgetGiB
 FROM dbo.TblBusiness b LEFT JOIN dbo.TblWhatsAppRetentionPreference p ON p.BusinessID=b.BusinessID
 WHERE (@after IS NULL OR b.BusinessID>@after)
 AND (@search=N'' OR CHARINDEX(@search,b.Name)>0 OR CHARINDEX(@search,b.Slug)>0)
 ORDER BY b.BusinessID OPTION(MAXDOP 1)`,[
  {name:"search",type:sql.NVarChar(100),value:search},{name:"after",type:sql.UniqueIdentifier,value:after??null}]);
 const items:StorageDirectoryItem[]=r.recordset.slice(0,PAGE_SIZE).map(row=>{
  if(row.StorageBudgetGiB!==null&&!STORAGE_BUDGET_GIB.some(n=>n===row.StorageBudgetGiB))throw Error("STORAGE_BUDGET_INVALID");
  return {businessId:row.BusinessID.toLowerCase(),name:row.Name,slug:row.Slug,budgetGiB:row.StorageBudgetGiB};
 });
 return {search,items,nextAfter:r.recordset.length>PAGE_SIZE?items.at(-1)!.businessId:null};
}
