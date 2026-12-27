// Opt-in operator adapter only. No live route, purge or migration integration.
import { createHash, createHmac } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { MAX_MEDIA_BYTES, validMediaKey, MediaStorageError, parseMediaRange, type ByteRange } from "./media-storage";

const EMPTY = createHash("sha256").update("").digest("hex");
const CHUNK = 64 * 1024;
const TIMEOUT_MS = 30_000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
const unavailable = () => new MediaStorageError("OBJECT_STORAGE_UNAVAILABLE",503);
const mismatch = () => new MediaStorageError("OBJECT_STORAGE_INTEGRITY_MISMATCH",409);
export type ObjectStoreConfig = {endpoint:string;bucket:string;region:string;accessKey:string;secretKey:string;sessionToken?:string};
export function validateObjectStoreConfig(config:ObjectStoreConfig) {
  let endpoint:URL;
  try{endpoint=new URL(config.endpoint);}catch{throw unavailable();}
  if(endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.pathname!=="/"||endpoint.search||endpoint.hash||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket)||! /^[a-z0-9-]{1,40}$/.test(config.region)||
    !/^[A-Za-z0-9]{8,128}$/.test(config.accessKey)||!config.secretKey||/[\r\n]/.test(config.secretKey)||
    (config.sessionToken!==undefined&&(!config.sessionToken||/[\r\n]/.test(config.sessionToken))))throw unavailable();
  return endpoint;
}
export function signObjectRequest(config:ObjectStoreConfig,method:"GET"|"HEAD"|"PUT",key:string,options:{now?:Date;size?:number;sha256?:string;range?:ByteRange}={}) {
  const endpoint=validateObjectStoreConfig(config);
  if(!validMediaKey(key))throw new MediaStorageError("INVALID_MEDIA_KEY",400);
  const path="/"+config.bucket+"/drvo-media/v1/"+key;
  const date=(options.now??new Date()).toISOString().replace(/[:-]|\.\d{3}/g,"");
  const short=date.slice(0,8),scope=short+"/"+config.region+"/s3/aws4_request";
  const payload=method==="PUT"?options.sha256:EMPTY;
  if(!payload||!/^[a-f0-9]{64}$/.test(payload))throw mismatch();
  const headers:Record<string,string>={"host":endpoint.host,"x-amz-content-sha256":payload,"x-amz-date":date};
  if(config.sessionToken)headers["x-amz-security-token"]=config.sessionToken;
  if(options.range){
    const {start,end}=options.range;
    if(method!=="GET"||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=MAX_MEDIA_BYTES)throw mismatch();
    headers.range="bytes="+start+"-"+end;
  }
  if(method==="PUT"){
    if(!Number.isSafeInteger(options.size)||options.size!<1||options.size!>MAX_MEDIA_BYTES)throw mismatch();
    headers["content-length"]=String(options.size);
    headers["content-type"]="application/octet-stream";
    headers["if-none-match"]="*";
    headers["x-amz-checksum-sha256"]=Buffer.from(payload,"hex").toString("base64");
  }
  const names=Object.keys(headers).sort();
  const canonical=method+"\n"+path+"\n\n"+names.map(n=>n+":"+headers[n].trim().replace(/\s+/g," ")+"\n").join("")+"\n"+names.join(";")+"\n"+payload;
  const toSign="AWS4-HMAC-SHA256\n"+date+"\n"+scope+"\n"+hash(canonical);
  const signingKey=hmac(hmac(hmac(hmac("AWS4"+config.secretKey,short),config.region),"s3"),"aws4_request");
  headers.authorization="AWS4-HMAC-SHA256 Credential="+config.accessKey+"/"+scope+", SignedHeaders="+names.join(";")+", Signature="+hmac(signingKey,toSign).toString("hex");
  return {url:endpoint.origin+path,headers};
}
type Fetcher=typeof fetch;
export class ObjectMediaStore {
  constructor(private readonly config:ObjectStoreConfig, private readonly request:Fetcher=fetch){validateObjectStoreConfig(config);}
  private async send(method:"HEAD"|"GET"|"PUT",key:string,opts:{size?:number;sha256?:string;body?:ReadableStream<Uint8Array>;signal?:AbortSignal;range?:ByteRange}={}){
    const signed=signObjectRequest(this.config,method,key,opts);
    const deadline=AbortSignal.timeout(TIMEOUT_MS);
    const init:RequestInit & {duplex?:"half"}={method,headers:signed.headers,redirect:"error",cache:"no-store",signal:opts.signal?AbortSignal.any([opts.signal,deadline]):deadline};
    if(opts.body){init.body=opts.body;init.duplex="half";}
    try{return await this.request(signed.url,init);}catch{throw unavailable();}
  }
  async inspect(key:string){
    const response=await this.send("HEAD",key);
    await response.body?.cancel().catch(()=>{});
    if(response.status===404)return null;
    if(response.status!==200)throw unavailable();
    const raw=response.headers.get("content-length");
    const size=raw&&/^[0-9]+$/.test(raw)?Number(raw):NaN;
    if(!Number.isSafeInteger(size)||size<1||size>MAX_MEDIA_BYTES)throw mismatch();
    return {size};
  }
  // The size is authoritative manifest metadata, not caller-supplied range length.
  // No retry to the local backend and no redirects or public URLs.
  async open(key:string,rangeHeader:string|null,size:number,signal?:AbortSignal){
    if(!validMediaKey(key)||!Number.isSafeInteger(size)||size<1||size>MAX_MEDIA_BYTES)throw mismatch();
    const range=parseMediaRange(rangeHeader,size);
    if(range==="INVALID")return {kind:"invalid-range" as const,size};
    const length=range?range.end-range.start+1:size;
    const response=await this.send("GET",key,{range:range??undefined,signal});
    const valid=response.status===(range?206:200)&&response.body&&
      response.headers.get("content-length")===String(length)&&
      (response.headers.get("content-encoding")??"identity")==="identity"&&
      (range?response.headers.get("content-range")==="bytes "+range.start+"-"+range.end+"/"+size:!response.headers.has("content-range"));
    if(!valid){
      await response.body?.cancel().catch(()=>{});
      if(response.status===404)throw new MediaStorageError("MEDIA_UNAVAILABLE",404);
      if(response.status===200||response.status===206)throw mismatch();
      throw unavailable();
    }
    const reader=response.body!.getReader();
    let received=0,closed=false;
    const close=async()=>{if(closed)return;closed=true;try{await reader.cancel();}catch{}finally{reader.releaseLock();}};
    const body=new ReadableStream<Uint8Array>({
      async pull(controller){
        try{
          const {done,value}=await reader.read();
          if(done){if(received!==length)throw mismatch();await close();controller.close();return;}
          received+=value.byteLength;
          if(received>length)throw mismatch();
          controller.enqueue(value);
        }catch(error){await close();controller.error(error instanceof MediaStorageError?error:unavailable());}
      },
      async cancel(){await close();}
    },{highWaterMark:CHUNK,size:chunk=>chunk.byteLength});
    return {kind:"stream" as const,size,length,range,body};
  }
  // Read the actual bytes, not ETag or user-defined object metadata.
  async verify(key:string,size:number,sha256:string){
    if(!Number.isSafeInteger(size)||size<1||size>MAX_MEDIA_BYTES||!/^[a-f0-9]{64}$/.test(sha256))throw mismatch();
    const response=await this.send("GET",key);
    if(response.status!==200||!response.body||response.headers.get("content-length")!==String(size)||
       (response.headers.get("content-encoding")??"identity")!=="identity"||response.headers.has("content-range")){
      await response.body?.cancel().catch(()=>{});throw mismatch();
    }
    const reader=response.body.getReader(),digest=createHash("sha256");
    let bytes=0;
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;
        bytes+=value.byteLength;if(bytes>size)throw mismatch();digest.update(value);}
      if(bytes!==size||digest.digest("hex")!==sha256)throw mismatch();
    }catch(e){if(e instanceof MediaStorageError)throw e;throw unavailable();}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }
  // Only a caller-owned immutable staged file; no arbitrary live-tree migration.
  // This method is not used by production routes until privacy and purge support.
  async publishVerified(key:string,file:string,size:number,sha256:string){
    if(!validMediaKey(key)||!Number.isSafeInteger(size)||size<1||size>MAX_MEDIA_BYTES||!/^[a-f0-9]{64}$/.test(sha256))throw mismatch();
    const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch(()=>{throw unavailable();});
    let stream:Readable|undefined;
    try{
      const st=await handle.stat();
      if(!st.isFile()||st.size!==size)throw mismatch();
      stream=handle.createReadStream({start:0,end:size-1,highWaterMark:CHUNK,autoClose:false});
      const body=Readable.toWeb(stream,{strategy:{highWaterMark:CHUNK,size:(chunk:Uint8Array)=>chunk.byteLength}}) as unknown as ReadableStream<Uint8Array>;
      const response=await this.send("PUT",key,{size,sha256,body});
      await response.body?.cancel().catch(()=>{});
      if(response.status!==200&&response.status!==412)throw unavailable();
      // Conditional conflict may be an earlier successful upload. Only exact
      // bytes can be adopted. Never retry with unconditional PUT or delete.
      await this.verify(key,size,sha256);
      return {created:response.status===200,verified:true as const};
    }finally{stream?.destroy();await handle.close().catch(()=>{});}
  }
}
