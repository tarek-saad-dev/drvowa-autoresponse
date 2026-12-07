import { describe,it,expect,vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp,writeFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ObjectMediaStore,signObjectRequest } from "@/modules/messaging/object-media-store";
const config={endpoint:"https://storage.example.test",bucket:"private-media",region:"us-east-1",accessKey:"syntheticKey",secretKey:"synthetic-secret"};
const key="a".repeat(64),bytes=Buffer.from("synthetic media"),digest=createHash("sha256").update(bytes).digest("hex");
const reply=(b:Buffer)=>new Response(new Uint8Array(b),{status:200,headers:{"content-length":String(b.length)}});
describe("isolated object storage adapter",()=>{
 it("signs conditional writes and forbids unsafe endpoints and keys",()=>{
  const s=signObjectRequest(config,"PUT",key,{size:bytes.length,sha256:digest,now:new Date("2026-12-07T00:00:00Z")});
  expect(s.url).toBe("https://storage.example.test/private-media/drvo-media/v1/"+key);
  expect(s.headers["if-none-match"]).toBe("*");
  expect(s.headers["x-amz-checksum-sha256"]).toBe(Buffer.from(digest,"hex").toString("base64"));
  expect(s.headers.authorization).toMatch(/Signature=[a-f0-9]{64}$/);
  expect(()=>signObjectRequest({...config,endpoint:"http://example.test"},"GET",key)).toThrow();
  expect(()=>signObjectRequest(config,"GET","../x")).toThrow();
 });
 it("does not mistake an access error for missing data",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(new Response(null,{status:403}));
  const store=new ObjectMediaStore(config,request);
  expect(await store.inspect(key)).toBeNull();
  await expect(store.inspect(key)).rejects.toMatchObject({status:503});
 });
 it("adopts only exact byte matches after a conditional conflict",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"drvo-object-test-"));
  try{
   const file=join(dir,"payload");await writeFile(file,bytes);
   const request=vi.fn<typeof fetch>(async(_url,init)=>{
    expect(init?.redirect).toBe("error");
    if(init?.method==="PUT"){
     expect((init.headers as Record<string,string>)["if-none-match"]).toBe("*");
     const received=Buffer.from(await new Response(init.body).arrayBuffer());
     expect(received).toEqual(bytes);
     return new Response(null,{status:412});
    }
    return reply(bytes);
   });
   expect(await new ObjectMediaStore(config,request).publishVerified(key,file,bytes.length,digest)).toEqual({created:false,verified:true});
   const bad=vi.fn<typeof fetch>(async(_url,init)=>init?.method==="PUT"?new Response(null,{status:412}):reply(Buffer.alloc(bytes.length,1)));
   await expect(new ObjectMediaStore(config,bad).publishVerified(key,file,bytes.length,digest)).rejects.toMatchObject({status:409});
  }finally{await rm(dir,{recursive:true,force:true});}
 });
 it("rejects truncated and mismatched readbacks",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(bytes.subarray(0,2))).mockResolvedValueOnce(reply(Buffer.alloc(bytes.length,1)));
  const store=new ObjectMediaStore(config,request);
  await expect(store.verify(key,bytes.length,digest)).rejects.toMatchObject({status:409});
  await expect(store.verify(key,bytes.length,digest)).rejects.toMatchObject({status:409});
 });
});

describe("private range reads",()=>{
 it("signs and validates a byte range",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValue(new Response("ynth",{status:206,headers:{"content-length":"4","content-range":"bytes 1-4/"+bytes.length}}));
  const r=await new ObjectMediaStore(config,request).open(key,"bytes=1-4",bytes.length);
  expect(r.kind).toBe("stream");if(r.kind!=="stream")throw Error("unexpected");
  expect(await new Response(r.body).text()).toBe("ynth");
  expect((request.mock.calls[0][1]?.headers as Record<string,string>).range).toBe("bytes=1-4");
  expect((request.mock.calls[0][1]?.headers as Record<string,string>).authorization).toContain("range");
 });
 it("rejects wrong range, encoded and short bodies without fallback",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(bytes)).mockResolvedValueOnce(new Response("x",{status:206,headers:{"content-length":"4","content-range":"bytes 1-4/"+bytes.length}}));
  const store=new ObjectMediaStore(config,request);
  await expect(store.open(key,"bytes=1-4",bytes.length)).rejects.toMatchObject({status:409});
  const r=await store.open(key,"bytes=1-4",bytes.length);if(r.kind!=="stream")throw Error("unexpected");
  await expect(new Response(r.body).text()).rejects.toMatchObject({status:409});
  expect(await store.open(key,"bytes=999-",bytes.length)).toEqual({kind:"invalid-range",size:bytes.length});expect(request).toHaveBeenCalledTimes(2);
 });
});
