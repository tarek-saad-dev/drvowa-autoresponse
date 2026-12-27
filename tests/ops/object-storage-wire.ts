// Actual HTTPS requests using Node fetch, verified by a small independent
// synthetic S3 contract fixture. Not an implementation or provider certification.
import assert from "node:assert/strict";
import {createHash,createHmac,timingSafeEqual,randomBytes} from "node:crypto";
import {createServer} from "node:https";
import type {IncomingMessage,ServerResponse} from "node:http";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import type {AddressInfo} from "node:net";
import {rehearseMediaCopy} from "./rehearse-media-copy";
import {ObjectMediaStore} from "../../src/modules/messaging/object-media-store";

const dir=process.argv[2];
if(!dir||!dir.startsWith("/tmp/drvo-object-wire.")||process.env.CI!=="true")throw Error("SYNTHETIC_ONLY");
const accessKey="fixtureAccessKey",secretKey=randomBytes(32).toString("hex"),sessionToken="fixture-session-token",region="us-east-1",bucket="private-fixture";
const key="a".repeat(64),missing="b".repeat(64),wrongKey="c".repeat(64);
const payload=Buffer.from("synthetic object wire payload"),digest=sha(payload);
const objects=new Map<string,Buffer>();
const stats={signedRequests:0,created:0,conflicts:0,rangeReads:0,authRejected:0,checksumRejected:0};
function sha(value:Buffer|string){return createHash("sha256").update(value).digest("hex");}
function mac(secret:Buffer|string,value:string){return createHmac("sha256",secret).update(value).digest();}
function authenticated(req:IncomingMessage,body:Buffer){
 const match=/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([a-f0-9]{64})$/.exec(req.headers.authorization??"");
 if(!match||match[1]!==accessKey||match[3]!==region||req.headers["x-amz-security-token"]!==sessionToken)return false;
 const date=req.headers["x-amz-date"];
 if(typeof date!=="string"||date.slice(0,8)!==match[2]||!/^\d{8}T\d{6}Z$/.test(date))return false;
 const fields=match[4].split(";");
 if(new Set(fields).size!==fields.length||fields.join(";")!==[...fields].sort().join(";"))return false;
 const required=["host","x-amz-content-sha256","x-amz-date","x-amz-security-token",...(req.method==="PUT"?["content-length","content-type","if-none-match","x-amz-checksum-sha256"]:[]),...(req.headers.range?["range"]:[])];
 if(required.some(n=>!fields.includes(n)))return false;
 const normalized:string[]=[];
 for(const field of fields){
  const value=req.headers[field];
  if(typeof value!=="string")return false;
  normalized.push(field+":"+value.trim().replace(/\s+/g," "));
 }
 const path=req.url??"";
 if(!/^\/private-fixture\/drvo-media\/v1\/[a-f0-9]{64}$/.test(path))return false;
 // Build canonical request from the received wire headers; no import of the
 // adapter signing code and no trust in its computed Authorization value.
 const canonical=[req.method,path,"",normalized.join("\n")+"\n",match[4],req.headers["x-amz-content-sha256"]].join("\n");
 const scope=[match[2],region,"s3","aws4_request"].join("/");
 let signing:Buffer|string="AWS4"+secretKey;
 for(const part of [match[2],region,"s3","aws4_request"])signing=mac(signing,part);
 const expected=mac(signing,["AWS4-HMAC-SHA256",date,scope,sha(canonical)].join("\n"));
 return timingSafeEqual(expected,Buffer.from(match[5],"hex"))&&req.headers["x-amz-content-sha256"]===sha(body);
}
async function serve(req:IncomingMessage,res:ServerResponse){
 const chunks:Buffer[]=[];let size=0;
 for await(const chunk of req){
  const b=Buffer.from(chunk);size+=b.length;
  if(size>4096){res.writeHead(413).end();return;}chunks.push(b);
 }
 const body=Buffer.concat(chunks);
 if(!authenticated(req,body)){stats.authRejected++;res.writeHead(403).end();return;}
 stats.signedRequests++;
 const id=req.url!.split("/").at(-1)!;
 if(req.method==="PUT"){
  if(req.headers["if-none-match"]!=="*"||req.headers["x-amz-checksum-sha256"]!==Buffer.from(sha(body),"hex").toString("base64")){
   stats.checksumRejected++;res.writeHead(400).end();return;
  }
  if(objects.has(id)){stats.conflicts++;res.writeHead(412).end();return;}
  if(objects.size>=2){res.writeHead(507).end();return;}
  objects.set(id,body);stats.created++;res.writeHead(200).end();return;
 }
 const data=objects.get(id);
 if(!data){res.writeHead(404).end();return;}
 if(req.method==="HEAD"){res.writeHead(200,{"Content-Length":data.length}).end();return;}
 if(req.method!=="GET"){res.writeHead(405).end();return;}
 if(req.headers.range){
  const r=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
  if(!r||Number(r[1])>Number(r[2])||Number(r[2])>=data.length){res.writeHead(416).end();return;}
  const start=Number(r[1]),end=Number(r[2]),part=data.subarray(start,end+1);
  stats.rangeReads++;res.writeHead(206,{"Content-Length":part.length,"Content-Range":"bytes "+start+"-"+end+"/"+data.length}).end(part);return;
 }
 res.writeHead(200,{"Content-Length":data.length}).end(data);
}
async function main(){
 const server=createServer({key:await readFile(join(dir,"key.pem")),cert:await readFile(join(dir,"cert.pem"))},(req,res)=>{void serve(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});});
 server.requestTimeout=10000;
 await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 try{
  const endpoint="https://127.0.0.1:"+(server.address() as AddressInfo).port;
  const config={endpoint,bucket,region,accessKey,secretKey,sessionToken};
  const store=new ObjectMediaStore(config);
  const file=join(dir,"payload");
  await writeFile(file,payload,{mode:0o600});
  assert.equal(await store.inspect(missing),null);
  assert.deepEqual(await store.publishVerified(key,file,payload.length,digest),{created:true,verified:true});
  assert.deepEqual(await store.inspect(key),{size:payload.length});
  assert.deepEqual(await store.publishVerified(key,file,payload.length,digest),{created:false,verified:true});
  const full=await store.open(key,null,payload.length);assert.equal(full.kind,"stream");
  if(full.kind!=="stream")throw Error("FULL_READ");
  assert.deepEqual(Buffer.from(await new Response(full.body).arrayBuffer()),payload);
  const range=await store.open(key,"bytes=1-4",payload.length);assert.equal(range.kind,"stream");
  if(range.kind!=="stream")throw Error("RANGE_READ");
  assert.deepEqual(Buffer.from(await new Response(range.body).arrayBuffer()),payload.subarray(1,5));
  assert.deepEqual(await store.open(key,"bytes=999-",payload.length),{kind:"invalid-range",size:payload.length});
  await assert.rejects(new ObjectMediaStore({...config,secretKey:"wrong-synthetic-secret"}).inspect(key),{status:503});
  await assert.rejects(new ObjectMediaStore({...config,sessionToken:"wrong-token"}).inspect(key),{status:503});
  // Same size, different bytes: conditional conflict cannot overwrite.
  const wrong=Buffer.alloc(payload.length,7);await writeFile(file,wrong);
  await assert.rejects(store.publishVerified(key,file,wrong.length,sha(wrong)),{status:409});
  await assert.rejects(store.publishVerified(wrongKey,file,wrong.length,digest),{status:503});
  await store.verify(key,payload.length,digest);
  assert.equal(objects.size,1);assert.equal(stats.created,1);assert.equal(stats.conflicts,2);assert.equal(stats.rangeReads,1);assert.equal(stats.authRejected,3);
  // A separate synthetic source can be retried after a lost copy acknowledgement.
  const source=join(dir,missing);await writeFile(source,payload,{mode:0o600});
  const candidate={messageId:"11111111-1111-4111-8111-111111111111",key:missing,size:payload.length,sha256:digest};
  await assert.rejects(rehearseMediaCopy(dir,{...candidate,sha256:"0".repeat(64)},store),/COPY_SOURCE_MISMATCH/);
  const first=await rehearseMediaCopy(dir,candidate,store);
  assert.deepEqual(first,{status:"COPY_VERIFIED_ONLY",created:true,manifestChanged:false,sourceDeleted:false});
  assert.deepEqual(await rehearseMediaCopy(dir,candidate,store),{...first,created:false});
  assert.deepEqual(await readFile(source),payload);assert.equal(objects.size,2);
  console.info("[object-storage-wire]",JSON.stringify({...stats,fixtureOnly:true,tlsVerified:true,providerCertified:false,copyRetryVerified:true,sourcePreserved:true}));
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
main().catch(()=>{console.error("OBJECT_STORAGE_WIRE_FAILED");process.exitCode=1;});
