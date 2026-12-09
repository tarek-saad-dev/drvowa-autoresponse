import Link from "next/link";
import {redirect} from "next/navigation";
import {z} from "zod";
import {requirePlatformAdmin} from "@/modules/platform-admin/service";
import {listStorageDirectory} from "@/modules/platform-admin/storage-directory";
import {AdminInfrastructureHealth} from "@/components/admin/admin-infrastructure-health";
import {AdminStorageCenter} from "@/components/admin/admin-storage-center";
export const dynamic="force-dynamic";
const href=(q:string,after?:string)=>"/admin/storage?"+new URLSearchParams({...(q?{q}:{}),...(after?{after}:{})}).toString();
export default async function AdminStoragePage({searchParams}:{searchParams:Promise<{q?:string|string[];after?:string|string[]}>}){
 const admin=await requirePlatformAdmin();
 if(admin.admin.role!=="SUPER_ADMIN")redirect("/admin");
 const params=await searchParams;
 const q=typeof params.q==="string"?params.q:"";
 const after=z.string().uuid().safeParse(params.after);
 const result=await listStorageDirectory({search:q,after:after.success?after.data:undefined});
 return <div className="space-y-5 pb-8">
  <header className="rounded-2xl border border-border bg-card p-5 sm:p-7">
   <p className="text-xs font-bold tracking-wide text-primary" dir="ltr">DATA CORE / STORAGE</p>
   <h1 className="mt-2 text-2xl font-bold sm:text-3xl">مركز إدارة التخزين</h1>
   <p className="mt-2 max-w-2xl text-sm leading-7 text-muted-foreground">راجع مساحة محتوى واتساب المسجلة لكل نشاط وحدد ميزانية استرشادية. لا يتم إيقاف استقبال الرسائل أو حذف الملفات أو تغيير الاشتراك من هذه الصفحة.</p>
  </header>
  <nav aria-label="أقسام إدارة التخزين" className="flex flex-wrap gap-2 text-sm font-bold"><a href="#storage-tenants" className="rounded-lg border border-border px-4 py-2">استخدام العملاء والميزانيات</a><a href="#storage-infrastructure" className="rounded-lg border border-border px-4 py-2">صحة البنية وسلامة الملفات</a></nav>
  <section id="storage-tenants" className="space-y-4 scroll-mt-24">
  <form method="GET" action="/admin/storage" className="flex flex-wrap gap-2 rounded-2xl border border-border bg-card p-4">
   <label htmlFor="storage-search" className="sr-only">اسم النشاط أو الرابط</label>
   <input id="storage-search" name="q" defaultValue={result.search} maxLength={100} placeholder="ابحث عن نشاط بالاسم أو الرابط" className="min-h-11 min-w-0 flex-1 rounded-xl border border-input bg-background px-3 text-sm"/>
   <button className="min-h-11 rounded-xl bg-primary px-5 font-bold text-primary-foreground" type="submit">بحث</button>
   {result.search&&<Link href="/admin/storage" prefetch={false} className="flex min-h-11 items-center px-3 text-sm font-bold">مسح</Link>}
  </form>
  <AdminStorageCenter key={result.search+":"+(after.success?after.data:"first")} items={result.items}/>
  <nav aria-label="صفحات دليل التخزين" className="flex flex-wrap justify-between gap-2 text-sm">
   {after.success&&<Link prefetch={false} href={href(result.search)} className="rounded-lg border border-border px-4 py-2">أول صفحة</Link>}
   {result.nextAfter&&<Link prefetch={false} href={href(result.search,result.nextAfter)} className="rounded-lg border border-border px-4 py-2">الصفحة التالية ←</Link>}
  </nav>
  </section>
  <section id="storage-infrastructure" className="scroll-mt-24"><AdminInfrastructureHealth/></section>
 </div>;
}
