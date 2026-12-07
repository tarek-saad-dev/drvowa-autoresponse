"use client";

import {useEffect,useId,useRef,useState} from "react";
import {Button} from "@/components/ui/button";
import {parseLiveTestClientView,shouldOfferAfterPairing,shouldPollLiveTest,type LiveTestClientView} from "@/modules/channels/live-test-client-policy";

const endpoint="/api/channels/whatsapp/live-test";
const pollMs=3500;
const requestTimeout=25_000;

export function WhatsAppLiveTest({state}:{state:string|null}){
 const ready=state==="READY";
 const headingId=useId();
 const descriptionId=useId();
 const dialog=useRef<HTMLDialogElement>(null);
 const previous=useRef<string|null>(null);
 const offer=useRef(false);
 const [available,setAvailable]=useState(false);
 const [open,setOpen]=useState(false);
 const [attempt,setAttempt]=useState<LiveTestClientView|null>(null);
 const [starting,setStarting]=useState(false);
 const [paused,setPaused]=useState(false);
 const [error,setError]=useState("");
 const [remaining,setRemaining]=useState(90);
 const deadline=useRef(0);
 const request=useRef<AbortController|null>(null);
 const active=useRef(false);

 useEffect(()=>{
  active.current=true;
  return()=>{active.current=false;request.current?.abort();};
 },[]);

 useEffect(()=>{
  if(shouldOfferAfterPairing(previous.current,state))offer.current=true;
  previous.current=state;
  if(!ready){
   offer.current=false;
   request.current?.abort();
   setAvailable(false);setOpen(false);setAttempt(null);setStarting(false);setPaused(false);setError("");
  }
 },[ready,state]);

 useEffect(()=>{
  if(!ready)return;
  const controller=new AbortController();
  void (async()=>{
   try{
    const r=await fetch(endpoint,{cache:"no-store",signal:controller.signal});
    const data=await r.json().catch(()=>null);
    if(controller.signal.aborted)return;
    const allowed=r.ok&&data?.available===true;
    setAvailable(allowed);
    if(allowed&&offer.current){offer.current=false;setOpen(true);}
   }catch{/* Existing connection UI is unaffected by unavailable diagnostics. */}
  })();
  return()=>controller.abort();
 },[ready]);

 useEffect(()=>{
  const node=dialog.current;
  if(!node)return;
  if(open&&ready&&available&&!node.open)node.showModal();
  else if((!open||!ready||!available)&&node.open)node.close();
 },[open,ready,available]);

 async function post(action:{action:"start"}|{action:"advance";attemptId:string},controller:AbortController){
  const timeout=window.setTimeout(()=>controller.abort("timeout"),requestTimeout);
  try{
   const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(action),cache:"no-store",signal:controller.signal});
   const data=await r.json().catch(()=>null);
   if(!r.ok){
    if(r.status===429)throw new Error("استنى شوية قبل ما تجرب تاني. فيه حد أقصى لعدد الاختبارات.");
    if(r.status===403||r.status===401)throw new Error("الاختبار غير متاح لحسابك حاليًا.");
    if(r.status===409)throw new Error("راجع اتصال واتساب وإعدادات الموظف الذكي قبل المحاولة.");
    throw new Error("تعذر متابعة الاختبار. تقدر تحاول تاني.");
   }
   const parsed=parseLiveTestClientView(data);
   if(!parsed||(action.action==="advance"&&parsed.attemptId.toLowerCase()!==action.attemptId.toLowerCase()))throw new Error("نتيجة الاختبار غير مؤكدة.");
   return parsed;
  }finally{window.clearTimeout(timeout);}
 }

 async function start(){
  if(request.current||starting||!ready||!available)return;
  const controller=new AbortController();request.current=controller;
  setStarting(true);setError("");setPaused(false);setAttempt(null);
  const started=Date.now();
  try{
   const result=await post({action:"start"},controller);
   if(controller.signal.aborted||!active.current)return;
   deadline.current=started+Math.min(90_000,Date.parse(result.expiresAt)-Date.parse(result.startedAt));
   setRemaining(Math.max(0,Math.ceil((deadline.current-Date.now())/1000)));
   setAttempt(result);
  }catch(err){
   if(active.current&&(!controller.signal.aborted||controller.signal.reason==="timeout")){
    setError(controller.signal.aborted?"لم نتمكن من تأكيد بدء الاختبار. انتظر انتهاء المحاولة قبل إعادة التشغيل.":err instanceof Error?err.message:"تعذر بدء الاختبار.");
   }
  }finally{
   if(request.current===controller){request.current=null;if(active.current)setStarting(false);}
  }
 }

 // Closing or hiding the dialog stops advancement. No interval overlaps a request.
 const attemptId=attempt?.attemptId;
 const attemptState=attempt?.state;
 useEffect(()=>{
  if(!open||!ready||!attemptId||attemptState!=="running"||paused)return;
  let stopped=false;
  let timer:number|undefined;
  let controller:AbortController|null=null;
  function schedule(){if(!stopped)timer=window.setTimeout(tick,pollMs);}
  async function tick(){
   if(stopped)return;
   if(Date.now()>=deadline.current){
    setAttempt(v=>v!==null&&v.attemptId===attemptId&&v.state==="running"?{...v,state:"expired",reply:null}:v);
    return;
   }
   if(!shouldPollLiveTest({open,ready,visible:!document.hidden,paused,state:attemptState??null,now:Date.now(),deadline:deadline.current})||request.current){schedule();return;}
   controller=new AbortController();request.current=controller;
   try{
    const result=await post({action:"advance",attemptId:attemptId!},controller);
    if(!stopped&&!controller.signal.aborted)setAttempt(result);
    if(result.state!=="running")return;
   }catch(err){
    if(!stopped&&(!controller.signal.aborted||controller.signal.reason==="timeout")){
     setPaused(true);setError("المتابعة اتوقفت مؤقتًا. استكمل نفس الاختبار من غير إعادة إرسال تلقائية.");
    }
    return;
   }finally{
    if(request.current===controller)request.current=null;
   }
   schedule();
  }
  timer=window.setTimeout(tick,250);
  return()=>{stopped=true;if(timer!==undefined)window.clearTimeout(timer);controller?.abort();};
 },[open,ready,attemptId,attemptState,paused]);

 useEffect(()=>{
  if(!open||attemptState!=="running")return;
  const tick=()=>{
   const left=Math.max(0,Math.ceil((deadline.current-Date.now())/1000));
   setRemaining(left);
   if(!left)setAttempt(v=>v?.state==="running"?{...v,state:"expired",reply:null}:v);
  };
  tick();const timer=window.setInterval(tick,1000);
  return()=>window.clearInterval(timer);
 },[open,attemptState]);

 if(!ready||!available)return null;
 const running=attempt?.state==="running";
 const verified=attempt?.state==="verified";
 const ended=attempt?.state==="expired"||attempt?.state==="invalidated";
 const stages=[
  {name:"إرسال الرسائل",detail:"رسالة حقيقية وصلت لرقم DRVO",verified:attempt?.outbound==="verified"},
  {name:"استقبال الرسائل",detail:"سؤال حقيقي وصل لنظامك",verified:attempt?.inbound==="verified"},
  {name:"الرد التلقائي",detail:"رد الموظف الذكي وصل لرقم الاختبار",verified:attempt?.aiReply==="verified"},
 ];
 return <>
  <Button variant="outline" size="sm" onClick={()=>setOpen(true)}>اختبار جاهزية واتساب</Button>
  <dialog ref={dialog} dir="rtl" aria-labelledby={headingId} aria-describedby={descriptionId}
   onCancel={e=>{e.preventDefault();setOpen(false);}} onClose={()=>setOpen(false)}
   className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/55">
   <div className="space-y-5 p-5 sm:p-6">
    <header className="flex items-start justify-between gap-3">
     <div>
      <span className="text-xs font-bold text-primary">DRVO • LIVE TEST</span>
      <h2 id={headingId} className="mt-1 text-xl font-black">اختبار جاهزية واتساب</h2>
      <p id={descriptionId} className="mt-2 text-sm leading-6 text-muted-foreground">نتأكد إن الرسائل بتوصل وإن الموظف الذكي بيرد فعليًا، برسائل اختبار لرقم DRVO فقط.</p>
     </div>
     <Button size="sm" variant="ghost" aria-label="إغلاق الاختبار" onClick={()=>setOpen(false)}>✕</Button>
    </header>
    <div className="space-y-2" aria-live="polite">
     {stages.map((stage,index)=>{
      const current=running&&!paused&&!stage.verified&&stages.slice(0,index).every(s=>s.verified);
      return <div key={stage.name} className="flex items-center gap-3 rounded-xl border border-border bg-surface/45 p-3">
       <span aria-hidden className={"grid h-9 w-9 shrink-0 place-items-center rounded-full border text-sm font-bold "+(stage.verified?"border-success/30 bg-success-soft text-success":"border-border text-muted-foreground")}>
        {stage.verified?"✓":current?<span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-e-transparent motion-reduce:animate-none"/>:index+1}
       </span>
       <div className="min-w-0 flex-1"><p className="text-sm font-bold">{stage.name}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{stage.detail}</p></div>
       <span className={"text-xs font-semibold "+(stage.verified?"text-success":"text-muted-foreground")}>{stage.verified?"تم التحقق":current?"جاري الفحص":ended?"غير مؤكد":"في الانتظار"}</span>
      </div>;
     })}
    </div>
    {verified?<div role="status" className="rounded-xl border border-success/30 bg-success-soft/40 p-3">
     <p className="font-bold text-success">نجحت الاختبارات الثلاثة</p>
     <p className="mt-1 text-xs leading-5 text-muted-foreground">النتيجة تخص جلسة الاتصال وقت الاختبار، مش ضمان لاستمرارها بعد كده.</p>
     {attempt?.reply&&<p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6">{attempt.reply}</p>}
    </div>:ended?<p role="status" className="rounded-xl border border-warning/30 p-3 text-sm text-warning">{attempt?.state==="invalidated"?"جلسة الاتصال أو الإعدادات اتغيرت.":"انتهت مدة الاختبار قبل تأكيد كل الخطوات."} تقدر تعمل اختبار جديد.</p>:running?<p className="text-xs text-muted-foreground">الوقت المتبقي: {remaining} ثانية. قفل النافذة يوقف المتابعة؛ أي رسالة بدأت بالفعل ممكن تكمل.</p>:<p className="text-xs text-muted-foreground">الاختبار اختياري. مش هنرسل أي رسالة قبل ما تضغط ابدأ.</p>}
    {error&&<p role="alert" className="text-sm leading-6 text-warning">{error}</p>}
    <div className="flex flex-col gap-2 sm:flex-row">
     {running?(paused?<Button className="flex-1" onClick={()=>{setPaused(false);setError("");}}>استكمل الاختبار</Button>:<Button className="flex-1" disabled>جاري التحقق...</Button>):verified?<Button className="flex-1" onClick={()=>setOpen(false)}>تم</Button>:<Button className="flex-1" loading={starting} onClick={()=>void start()}>{ended?"اختبار جديد":"ابدأ الاختبار"}</Button>}
     {!verified&&<Button variant="ghost" onClick={()=>setOpen(false)}>{running?"إغلاق":"مش دلوقتي"}</Button>}
    </div>
   </div>
  </dialog>
 </>;
}
