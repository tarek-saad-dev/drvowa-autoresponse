import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {mkdtemp,readFile,readdir,rm,writeFile,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {mediaKey,mediaRoot,stageMedia,openStoredMedia,parseMediaRange,removeStoredMedia,MAX_MEDIA_BYTES} from "@/modules/messaging/media-storage";
let root:string;
const key=mediaKey("channel-a","provider-message");
const bytes=new TextEncoder().encode("hello world");
function body(chunks:Uint8Array[]){return new ReadableStream<Uint8Array>({start(c){for(const x of chunks)c.enqueue(x);c.close();}});}
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),"drvo-media-test-"));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
describe("local media adapter",()=>{
 it("stages multiple chunks then publishes the exact legacy key without overwriting",async()=>{
  const stage=await stageMedia(body([bytes.slice(0,5),bytes.slice(5)]),bytes.length,undefined,root);
  try{
   expect(stage.size).toBe(11);expect(stage.sha256).toMatch(/^[a-f0-9]{64}$/);
   expect(await readdir(root)).toEqual([expect.stringMatching(/^\.upload-/)]);
   await stage.publish(key);
   expect(await readFile(join(root,key),"utf8")).toBe("hello world");
   const duplicate=await stageMedia(body([new TextEncoder().encode("other")]),5,undefined,root);
   try{await expect(duplicate.publish(key)).rejects.toMatchObject({code:"MEDIA_RECONCILIATION_REQUIRED"});}finally{await duplicate.dispose();}
   expect(await readFile(join(root,key),"utf8")).toBe("hello world");
   const retry=await stageMedia(body([bytes]),11,undefined,root);
   try{await expect(retry.publish(key)).resolves.toBeUndefined();}finally{await retry.dispose();}
  }finally{await stage.dispose();}
  expect(await readdir(root)).toEqual([key]);
 });
 it("rejects oversize, mismatched length and interrupted streams, cleaning its own stage",async()=>{
  await expect(stageMedia(body([bytes]),MAX_MEDIA_BYTES+1,undefined,root)).rejects.toMatchObject({status:413});
  await expect(stageMedia(body([bytes]),4,undefined,root)).rejects.toMatchObject({status:413});
  await expect(stageMedia(body([bytes]),12,undefined,root)).rejects.toMatchObject({status:400});
  const cancel=new AbortController();cancel.abort();
  await expect(stageMedia(body([bytes]),11,cancel.signal,root)).rejects.toMatchObject({status:408});
  expect(await readdir(root)).toEqual([]);
 });
 it("bounds concurrent staged uploads and releases slots on disposal",async()=>{
  const stages=[];
  try{
   for(let i=0;i<8;i++)stages.push(await stageMedia(body([bytes]),11,undefined,root));
   await expect(stageMedia(body([bytes]),11,undefined,root)).rejects.toMatchObject({code:"MEDIA_UPLOAD_BUSY"});
  }finally{await Promise.all(stages.map(s=>s.dispose()));}
  const stage=await stageMedia(body([bytes]),11,undefined,root);await stage.dispose();
  expect(await readdir(root)).toEqual([]);
 });
 it("reads existing files with full and single range streams, no full file buffering",async()=>{
  await writeFile(join(root,key),bytes);
  const full=await openStoredMedia(key,null,root);
  expect(full.kind).toBe("stream");if(full.kind!=="stream")throw Error("bad");
  expect(full.length).toBe(11);expect(await new Response(full.body).text()).toBe("hello world");
  const partial=await openStoredMedia(key,"bytes=6-",root);
  if(partial.kind!=="stream")throw Error("bad");
  expect(partial.range).toEqual({start:6,end:10});expect(partial.length).toBe(5);expect(await new Response(partial.body).text()).toBe("world");
  expect(await openStoredMedia(key,"bytes=11-",root)).toEqual({kind:"invalid-range",size:11});
  const canceled=await openStoredMedia(key,null,root);if(canceled.kind==="stream")await canceled.body.cancel();
 });
 it("rejects traversal and symlinks; authorized delete preserves unrelated media",async()=>{
  await expect(openStoredMedia("../outside",null,root)).rejects.toMatchObject({code:"INVALID_MEDIA_KEY"});
  const other=mediaKey("channel-b","provider-message");
  await writeFile(join(root,other),bytes);
  await symlink(join(root,other),join(root,key));
  await expect(openStoredMedia(key,null,root)).rejects.toMatchObject({status:404});
  await removeStoredMedia(root,key);expect(await readFile(join(root,other),"utf8")).toBe("hello world");
  await expect(openStoredMedia(key,null,root)).rejects.toMatchObject({status:404});
 });
 it("keeps message key tenant-channel scoped and existing root compatibility",()=>{
  expect(key).not.toBe(mediaKey("channel-b","provider-message"));expect(typeof mediaRoot()).toBe("string");
  expect(parseMediaRange("bytes=-5",11)).toEqual({start:6,end:10});
  expect(parseMediaRange("bytes=0-99",11)).toEqual({start:0,end:10});
  for(const h of ["bytes=-0","bytes=8-2","bytes=0-1,2-3","bytes=abc","bytes=-"])expect(parseMediaRange(h,11)).toBe("INVALID");
 });
});
