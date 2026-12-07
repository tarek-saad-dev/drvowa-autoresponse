import {describe,it,expect,vi} from "vitest";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deleteMediaByBackend,openMediaByBackend,resolveMediaBackend} from "@/modules/messaging/media-backend";
const key="a".repeat(64);
describe("manifest backend dispatch",()=>{
 it("routes legacy null to local, never guesses unknown metadata",()=>{
  expect(resolveMediaBackend(null)).toBe("LOCAL");expect(resolveMediaBackend("LOCAL")).toBe("LOCAL");
  expect(resolveMediaBackend("S3")).toBe("S3");
  expect(()=>resolveMediaBackend(undefined)).toThrow("MEDIA_BACKEND_UNSUPPORTED");
  expect(()=>resolveMediaBackend("s3")).toThrow("MEDIA_BACKEND_UNSUPPORTED");
 });
 it("does not delete a local file on a remote or unknown queue entry",async()=>{
  const root=await mkdtemp(join(tmpdir(),"drvo-backend-"));
  try{
   const file=join(root,key);await writeFile(file,"synthetic");
   await expect(deleteMediaByBackend(root,key,"S3")).rejects.toThrow("REMOTE_PURGE_NOT_ACTIVATED");
   await expect(deleteMediaByBackend(root,key,"UNKNOWN")).rejects.toThrow("MEDIA_BACKEND_UNSUPPORTED");
   expect(await readFile(file,"utf8")).toBe("synthetic");
   await deleteMediaByBackend(root,key,null);
   await expect(readFile(file)).rejects.toMatchObject({code:"ENOENT"});
  }finally{await rm(root,{recursive:true,force:true});}
 });
 it("requires a remote reader and manifest size, does not fall back",async()=>{
  const open=vi.fn().mockResolvedValue({kind:"invalid-range",size:9});
  const options={key,backend:"S3",size:9,rangeHeader:"bytes=10-"};
  await expect(openMediaByBackend(options)).rejects.toThrow("OBJECT_STORAGE_NOT_ACTIVATED");
  await expect(openMediaByBackend({...options,size:null,remote:{open}})).rejects.toThrow("MEDIA_MANIFEST_INCOMPLETE");
  expect(open).not.toHaveBeenCalled();
  expect(await openMediaByBackend({...options,remote:{open}})).toEqual({kind:"invalid-range",size:9});
  expect(open).toHaveBeenCalledWith(key,"bytes=10-",9,undefined);
 });
});
