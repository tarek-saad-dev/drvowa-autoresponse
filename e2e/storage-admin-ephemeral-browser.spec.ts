import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";
import {closePool,query,sql} from "../src/lib/db";
import {upsertPlatformAdmin} from "../src/modules/platform-admin/repository";

const uuid=(name:string,value:string)=>({name,type:sql.UniqueIdentifier,value});
const str=(name:string,value:string,n=256)=>({name,type:sql.NVarChar(n),value});
test("storage admin browser acceptance on disposable SQL and actual Next routes",async({page,baseURL})=>{
 expect(process.env.GITHUB_ACTIONS).toBe("true");
 expect(process.env.CI).toBe("true");
 expect(process.env.DRVO_TEST_ISOLATED_DB).toBe("1");
 expect(process.env.DB_NAME).toBe("crm_ephemeral_ci");
 expect(process.env.DB_SERVER).toBe("localhost");
 // Runtime check also narrows Playwright's optional baseURL for TypeScript.
 if(baseURL!=="http://localhost:3000")throw Error("UNSAFE_BROWSER_TEST_TARGET");
 expect(process.env.DRVO_MEDIA_STORAGE_DIR??"").toBe("");
 test.setTimeout(180_000);
 try{
  const identity=await query<{db:string}>("SELECT DB_NAME() db");
  expect(identity.recordset[0]?.db).toBe("crm_ephemeral_ci");
  const business=randomUUID(),other=randomUUID(),prefix="storage-browser-"+randomUUID();
  const target=prefix+" Alpha",neighbor=prefix+" Bravo";
  for(const [id,name] of [[business,target],[other,neighbor]]){
   await query("INSERT INTO dbo.TblBusiness(BusinessID,Name,Slug,Category,CountryCode,Locale,Timezone,Status) VALUES(@business,@name,@slug,N'salon',N'EG',N'ar-EG',N'Africa/Cairo',N'ACTIVE')",
    [uuid("business",id),str("name",name,200),str("slug","browser-"+id,100)]);
  }
  const health="/api/admin/storage/health?kind=integrity";
  const budget="/api/admin/subscriptions/"+business+"/storage-budget";
  expect((await page.request.get(health)).status()).toBe(401);
  const signup=await page.request.post("/api/auth/signup",{headers:{Origin:baseURL},data:{
   email:prefix+"@example.test",password:"SyntheticBrowser!234567",fullName:"Synthetic Storage Admin"
  }});
  expect(signup.status()).toBe(201);
  const userId=(await signup.json()).user.userId as string;
  expect(userId).toMatch(/^[a-f0-9-]{36}$/i);
  expect((await page.request.get(health)).status()).toBe(403);
  expect((await page.request.get(budget)).status()).toBe(403);
  await upsertPlatformAdmin({userId,role:"BILLING_ADMIN"});
  expect((await page.request.get(health)).status()).toBe(403);
  expect((await page.request.put(budget,{headers:{Origin:baseURL},data:{budgetGiB:5,expectedBudgetGiB:null,reason:"synthetic forbidden"}})).status()).toBe(403);
  await upsertPlatformAdmin({userId,role:"SUPER_ADMIN"});
  const calls:string[]=[];
  page.on("request",req=>{
   const u=new URL(req.url());
   if(u.pathname==="/api/admin/storage/health"||u.pathname.endsWith("/storage-budget"))calls.push(req.method()+" "+u.pathname);
  });
  const storage="/admin/storage?q="+encodeURIComponent(prefix);
  await page.setViewportSize({width:1280,height:800});
  await page.goto(storage);
  await expect(page.getByRole("heading",{name:"مركز إدارة التخزين"})).toBeVisible();
  // Verify an actual local font face for both scripts, not only a CSS fallback.
  const fontEvidence=await page.evaluate(async()=>{
   const loaded=await document.fonts.load('400 16px "Cairo Variable"',"مرحبا DRVO");
   return {faces:loaded.length,loaded:loaded.every(face=>face.status==="loaded"),family:getComputedStyle(document.body).fontFamily};
  });
  expect(fontEvidence.faces).toBeGreaterThan(0);expect(fontEvidence.loaded).toBe(true);expect(fontEvidence.family).toContain("Cairo Variable");
  await expect(page.getByRole("link",{name:"إدارة التخزين",exact:true})).toHaveAttribute("aria-current","page");
  await expect(page.getByRole("button",{name:new RegExp(target)})).toBeVisible();
  await expect(page.getByRole("button",{name:new RegExp(neighbor)})).toBeVisible();
  await expect(page.getByText("لم يتم إجراء أي فحص في هذه الجلسة.",{exact:false})).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByRole("button",{name:new RegExp(target)}).click();
  await expect(page.getByRole("button",{name:"حساب الاستخدام"})).toBeVisible();
  expect(calls).toEqual([]);
  const usageResponse=page.waitForResponse(r=>new URL(r.url()).pathname===budget&&r.request().method()==="GET");
  await page.getByRole("button",{name:"حساب الاستخدام"}).click();
  const usage=await usageResponse;expect(usage.status()).toBe(200);expect(usage.headers()["cache-control"]).toContain("no-store");
  expect(await usage.json()).toMatchObject({budgetGiB:null,knownBytes:0,messageRows:0,enforced:false});
  const select=page.getByRole("combobox",{name:"الميزانية",exact:true});
  const reason=page.getByRole("textbox",{name:"سبب التعديل",exact:true});
  const save=page.getByRole("button",{name:"حفظ الميزانية"});
  await expect(select).toHaveValue("none");
  await expect(save).toBeDisabled();
  await select.selectOption("5");await expect(save).toBeDisabled();
  await reason.fill("Synthetic budget browser acceptance");
  await expect(save).toBeEnabled();
  page.once("dialog",d=>void d.accept());
  const saveResponse=page.waitForResponse(r=>new URL(r.url()).pathname===budget&&r.request().method()==="PUT");
  await save.click();expect((await saveResponse).status()).toBe(200);
  await expect(page.getByText("تم حفظ الميزانية الاسترشادية.",{exact:false})).toBeVisible();
  const readBudget=async(id:string)=>(await query<{StorageBudgetGiB:number|null}>("SELECT StorageBudgetGiB FROM dbo.TblWhatsAppRetentionPreference WHERE BusinessID=@business",[uuid("business",id)])).recordset[0]?.StorageBudgetGiB??null;
  expect(await readBudget(business)).toBe(5);expect(await readBudget(other)).toBeNull();
  // A separate synthetic operator changes the stored value after UI measurement.
  await query("UPDATE dbo.TblWhatsAppRetentionPreference SET StorageBudgetGiB=10 WHERE BusinessID=@business",[uuid("business",business)]);
  await select.selectOption("25");await reason.fill("Synthetic stale edit");
  page.once("dialog",d=>void d.accept());
  const conflict=page.waitForResponse(r=>new URL(r.url()).pathname===budget&&r.request().method()==="PUT");
  await save.click();expect((await conflict).status()).toBe(409);
  await expect(page.getByText("تغيرت الميزانية من جلسة أخرى.",{exact:false})).toBeVisible();
  expect(await readBudget(business)).toBe(10);
  await page.getByRole("button",{name:"حساب الاستخدام"}).click();
  await expect(select).toHaveValue("10");
  // Four budget requests use exactly the existing per-admin minute allowance.
  expect(calls.filter(x=>x.endsWith("/storage-budget"))).toHaveLength(4);
  await page.getByRole("button",{name:"تحقق من بصمة الملفات"}).click();
  await expect(page.getByRole("heading",{name:/سلامة محتوى الملفات — غير متاحة/})).toBeVisible();
  await expect(page.getByText("مسار الميديا الصريح غير متاح",{exact:false})).toBeVisible();
  expect(calls.filter(x=>x.includes("/storage/health"))).toHaveLength(1);
  // The same real page at a phone viewport; verify panels remain contained,
  // excluding the intentionally horizontally scrolling global navigation.
  await page.setViewportSize({width:390,height:844});
  for(const selector of ["#storage-tenants","#storage-infrastructure"]){
   await expect.poll(()=>page.locator(selector).evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  }
  await expect(page.getByRole("button",{name:"تحقق من بصمة الملفات"})).toBeVisible();
  expect(await readBudget(other)).toBeNull();
  console.info("[storage-browser-ci] roles=PASS explicit_checks=PASS budget_cas=PASS unavailable_integrity=PASS mobile_containment=PASS synthetic_only=true");
 }finally{await closePool();}
});
