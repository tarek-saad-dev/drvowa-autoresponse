import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, link, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { MAX_MEDIA_BYTES, reserveMediaStage } from "./media-stage-reservations";
export { MAX_MEDIA_BYTES } from "./media-stage-reservations";
const CHUNK_BYTES = 64 * 1024;

export class MediaStorageError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); }
}
export function mediaRoot() {
  // Compatibility: do not move or silently switch the existing store.
  return process.env.DRVO_MEDIA_STORAGE_DIR || join(process.cwd(), "data", "whatsapp-media");
}
export function mediaKey(channelId: string, providerId: string) {
  return createHash("sha256").update(channelId + ":" + providerId).digest("hex");
}
export function validMediaKey(key: string) { return /^[0-9a-f]{64}$/.test(key); }
function objectPath(root: string, key: string) {
  if (!validMediaKey(key)) throw new MediaStorageError("INVALID_MEDIA_KEY",400);
  return join(root,key);
}
function errno(error: unknown) { return (error as NodeJS.ErrnoException | null)?.code; }
async function matchesPublishedObject(path:string,size:number,checksum:string){
  let handle:Awaited<ReturnType<typeof open>>|undefined;
  try{
    handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==size)return false;
    const hash=createHash("sha256");let read=0;
    const stream=handle.createReadStream({highWaterMark:CHUNK_BYTES,autoClose:false});
    for await(const chunk of stream){read+=chunk.length;if(read>size)return false;hash.update(chunk);}
    return read===size&&hash.digest("hex")===checksum;
  }catch{return false;}
  finally{if(handle)await handle.close().catch(()=>{});}
}

export type StagedMedia = {
  size: number;
  sha256: string;
  publish(key: string): Promise<void>;
  dispose(): Promise<void>;
};

// Stage before opening a SQL transaction. Bound in-flight staging per process;
// never accumulate complete attachments in RAM. Only this upload's temp file
// may be removed by its disposal handler.
export async function stageMedia(body: ReadableStream<Uint8Array>, expectedBytes: number, signal?: AbortSignal, root = mediaRoot(), businessId?: string): Promise<StagedMedia> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_MEDIA_BYTES)
    throw new MediaStorageError("INVALID_MEDIA_SIZE",413);
  const reservation=reserveMediaStage(expectedBytes,businessId);
  if(!reservation)throw new MediaStorageError("MEDIA_UPLOAD_BUSY",503);
  let directory: string | undefined, temp: string | undefined, disposed = false, published = false;
  const dispose = async () => {
    if(disposed)return;
    disposed=true;
    try {
      if(temp)await rm(temp,{force:true});
      if(directory)await rmdir(directory);
    }catch{console.warn("[media-storage] stage_cleanup_pending");}
    finally{reservation.release();}
  };
  try {
    await mkdir(root,{recursive:true,mode:0o700});
    directory=await mkdtemp(join(root,".upload-"));
    temp=join(directory,"payload");
    const hash=createHash("sha256");
    let size=0;
    const count=new Transform({highWaterMark:CHUNK_BYTES,transform(chunk:Buffer,_encoding,done){
      size+=chunk.length;
      if(size>expectedBytes||size>MAX_MEDIA_BYTES){done(new MediaStorageError("MEDIA_SIZE_EXCEEDED",413));return;}
      hash.update(chunk);done(null,chunk);
    }});
    const deadline=AbortSignal.timeout(60_000);
    const combined=signal?AbortSignal.any([signal,deadline]):deadline;
    await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>,{highWaterMark:CHUNK_BYTES}),count,createWriteStream(temp,{flags:"wx",mode:0o600,highWaterMark:CHUNK_BYTES}),{signal:combined});
    if(size!==expectedBytes)throw new MediaStorageError("MEDIA_INCOMPLETE",400);
    const handle=await open(temp,"r+");
    try{await handle.sync();}finally{await handle.close();}
    const checksum=hash.digest("hex");
    const stagedPath=temp;
    return {
      size,sha256:checksum,dispose,
      async publish(key){
        if(disposed||published)throw new MediaStorageError("MEDIA_STAGE_UNAVAILABLE",409);
        try{
          // Atomic same-filesystem publication, never overwrite existing media.
          const target=objectPath(root,key);
          try{await link(stagedPath,target);}
          catch(error){
            if(errno(error)!=="EEXIST")throw error;
            // A crash between publication and SQL commit may leave an exact
            // orphan. Reattach only a byte-for-byte match under the caller's
            // tenant privacy lock; mismatch always requires operator review.
            if(!(await matchesPublishedObject(target,size,checksum)))
              throw new MediaStorageError("MEDIA_RECONCILIATION_REQUIRED",409);
          }
          // Persist the directory entry before allowing the SQL reference.
          const dir=await open(root,"r");
          try{await dir.sync();}finally{await dir.close();}
          published=true;
        }catch(error){
          if(error instanceof MediaStorageError)throw error;
          throw new MediaStorageError("MEDIA_STORAGE_UNAVAILABLE",503);
        }
      },
    };
  }catch(error){
    await dispose();
    if(error instanceof MediaStorageError)throw error;
    if(signal?.aborted||errno(error)==="ABORT_ERR")throw new MediaStorageError("MEDIA_UPLOAD_INTERRUPTED",408);
    throw new MediaStorageError("MEDIA_STORAGE_UNAVAILABLE",503);
  }
}

// Used only by the existing authorized purge path, never by a read or
// ambiguous SQL commit. The caller must retain its current privacy lock.
export async function removeStoredMedia(root:string,key:string) {
  try{await rm(objectPath(root,key),{force:true});}
  catch(error){if(error instanceof MediaStorageError)throw error;throw new MediaStorageError("MEDIA_STORAGE_UNAVAILABLE",503);}
}
export type ByteRange={start:number;end:number};
export function parseMediaRange(header:string|null,size:number): ByteRange|null|"INVALID" {
  if(header===null)return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if(!m||(!m[1]&&!m[2])||!Number.isSafeInteger(size)||size<1)return "INVALID";
  if(!m[1]){
    const suffix=Number(m[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return "INVALID";
    return {start:Math.max(0,size-suffix),end:size-1};
  }
  const start=Number(m[1]), requestedEnd=m[2]?Number(m[2]):size-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(requestedEnd)||start>=size||requestedEnd<start)return "INVALID";
  return {start,end:Math.min(size-1,requestedEnd)};
}
export async function openStoredMedia(key:string,rangeHeader:string|null,root=mediaRoot()){
  let handle:Awaited<ReturnType<typeof open>>|undefined;
  try{
    handle=await open(objectPath(root,key),constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=await handle.stat();
    if(!stat.isFile())throw new MediaStorageError("MEDIA_UNAVAILABLE",404);
    const size=stat.size;
    const range=parseMediaRange(rangeHeader,size);
    if(range==="INVALID"){await handle.close();return {kind:"invalid-range" as const,size};}
    if(size===0){await handle.close();return {kind:"stream" as const,size,length:0,range:null,body:new ReadableStream<Uint8Array>({start(controller){controller.close();}})};}
    const stream=handle.createReadStream({start:range?.start??0,end:range?.end??size-1,highWaterMark:CHUNK_BYTES,autoClose:true});
    // Use byte-based backpressure; canceling the web stream destroys the file stream.
    const body=Readable.toWeb(stream,{strategy:{highWaterMark:CHUNK_BYTES,size:(chunk:Uint8Array)=>chunk.byteLength}}) as unknown as ReadableStream<Uint8Array>;
    return {kind:"stream" as const,size,length:range?range.end-range.start+1:size,range,body};
  }catch(error){
    if(handle)await handle.close().catch(()=>{});
    if(error instanceof MediaStorageError)throw error;
    if(["ENOENT","ELOOP","ENOTDIR"].includes(errno(error)||""))throw new MediaStorageError("MEDIA_UNAVAILABLE",404);
    throw new MediaStorageError("MEDIA_STORAGE_UNAVAILABLE",503);
  }
}
