import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {grsaiImageTransport} from '../src/main/grsai-image';
import {blankParams} from '../src/shared/media';

const params={...blankParams('image'),prompt:'纸船经过桥下'};
const blobUrl='https://file5.aitohumanize.com/file/fixture.webp?signature=test-only';

test('回放 Grsai 独立提交、查询和下载，鉴权不传给 CDN',async()=>{
 const image=await readFile('public/media/train.webp');
 const calls:string[]=[];
 const driver=grsaiImageTransport('cn','fixture-key',async(input,opts)=>{
  const url=new URL(String(input));calls.push(url.pathname);
  assert.equal(opts?.redirect,new URL(String(input)).pathname.startsWith('/v1/')?'error':'follow');
  const auth=new Headers(opts?.headers).get('Authorization');
  if(url.pathname.endsWith('/generate')){
   assert.equal(url.origin,'https://grsai.dakka.com.cn');assert.equal(auth,'Bearer fixture-key');assert.equal(opts?.method,'POST');
   assert.deepEqual(JSON.parse(String(opts.body)),{model:'nano-banana-2',prompt:params.prompt,images:[],aspectRatio:'1:1',imageSize:'1K',replyType:'async'});
   return Response.json({id:'upstream+001'});
  }
  if(url.pathname.endsWith('/result')){
   assert.equal(url.searchParams.get('id'),'upstream+001');assert.equal(auth,'Bearer fixture-key');
   return Response.json({id:'upstream+001',status:'succeeded',results:[{url:blobUrl}],usage:{credits:600}});
  }
  assert.equal(url.href,blobUrl);assert.equal(auth,null);
  return new Response(new Uint8Array(image),{headers:{'content-type':'image/webp'}});
 });
 const submission=await driver.submit('nano-banana-2',params);assert.equal(submission.state,'pending');
 const result=await driver.query(submission.id);assert.equal(result.state,'download_pending');assert.equal(result.credits,600);
 assert.deepEqual(await driver.download(result.url!),image);
 assert.deepEqual(calls,['/v1/api/generate','/v1/api/result','/file/fixture.webp']);
});

// 回放本次联调观察到的精确主机及完整短片范围，确保局部响应不会保存。
test('视频仅接受覆盖整个MP4的范围响应',async()=>{
 const clip=Buffer.from('0000ftyp00000000');const image=await readFile('public/media/train.webp');
 let range='bytes 0-15/16';let body=clip;let calls=0;
 const driver=grsaiImageTransport('global','fixture-key',async(input,opts)=>{
  calls++;assert.equal(opts?.redirect,new URL(String(input)).pathname.startsWith('/v1/')?'error':'follow');assert.equal(new Headers(opts?.headers).get('Authorization'),null);
  if(new URL(String(input)).hostname==='file2.aitohumanize.com'){
   assert.equal(new Headers(opts?.headers).get('Range'),null);
   return new Response(new Uint8Array(image),{headers:{'content-type':'image/webp'}});
  }
  assert.equal(new Headers(opts?.headers).get('Range'),'bytes=0-');
  return new Response(new Uint8Array(body),{status:206,headers:{'content-type':'video/mp4','content-range':range}});
 });
 assert.deepEqual(await driver.download('https://file2.aitohumanize.com/sample.webp'),image);
 const url='https://file6.aitohumanize.com/sample.mp4';assert.deepEqual(await driver.download(url,'video'),clip);
 for(range of ['bytes 0-7/16','bytes 8-15/16','bytes 0-15/*'])await assert.rejects(driver.download(url,'video'),{code:'GRSAI_DOWNLOAD_RANGE'});
 range='bytes 0-15/16';body=clip.subarray(0,8);await assert.rejects(driver.download(url,'video'),{code:'GRSAI_DOWNLOAD_RANGE'});
 assert.equal(calls,6);
});

test('一次付费提交失败不重发；下载拒绝非法协议、超限和伪造类型',async()=>{
 let calls=0;let scenario='timeout';
 const driver=grsaiImageTransport('global','fixture-key',async()=>{
  calls++;
  if(scenario==='timeout')throw new Error('synthetic timeout');
  if(scenario==='large')return new Response('',{headers:{'content-type':'image/webp','content-length':String(25*1024*1024)}});
  return new Response('not an image',{headers:{'content-type':'image/webp'}});
 });
 await assert.rejects(driver.submit('nano-banana-2',params),/不会自动重发/);assert.equal(calls,1);
 for(const url of ['file:///tmp/result.webp','data:image/png;base64,AA==','ftp://storage.example/result.webp'])await assert.rejects(driver.download(url),/不会重新提交/);
 assert.equal(calls,1);
 for(scenario of ['large','wrong-mime'])await assert.rejects(driver.download(blobUrl),/不会重新提交/);
 assert.equal(calls,3);
});

/** 上游百分比仅在有效范围内透传；提交等待独立于普通查询且不重发。 */
test('媒体提交等待60秒且查询保留真实进度',async()=>{
 const timeout=AbortSignal.timeout,limits:number[]=[];AbortSignal.timeout=(ms:number)=>{limits.push(ms);return timeout(ms);};
 try{const driver=grsaiImageTransport('global','fixture-key',async(url)=>Response.json(String(url).includes('/generate')?{id:'progress-id',status:'running'}:{id:'progress-id',status:'running',progress:37}));await driver.submitMedia('gpt-image-2.6',params,[]);assert.equal((await driver.query('progress-id')).progress,37);assert.deepEqual(limits,[60000,20000]);}finally{AbortSignal.timeout=timeout;}
});

/** 瞬时断流只重试已有下载，不执行生成；文件校验错误不重试。 */
test('已有结果连接中断重试一次，错误说明保留脱敏代码',async()=>{const image=await readFile('public/media/train.webp');let calls=0;const driver=grsaiImageTransport('global','fixture-key',async()=>{if(++calls===1)throw Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});return new Response(new Uint8Array(image),{headers:{'content-type':'image/webp'}});});assert.deepEqual(await driver.download(blobUrl),image);assert.equal(calls,2);let failures=0;const broken=grsaiImageTransport('global','fixture-key',async()=>{failures++;throw Object.assign(new TypeError('fetch failed'),{cause:{code:'UND_ERR_SOCKET'}});});await assert.rejects(broken.download(blobUrl),/UND_ERR_SOCKET/);assert.equal(failures,2);});

/** 图片和视频共用十分钟下载窗口，避免慢网仍被旧45秒上限中断。 */
test('图片及视频每次下载允许等待10分钟',async()=>{
 const timeout=AbortSignal.timeout,limits:number[]=[];AbortSignal.timeout=(ms:number)=>{limits.push(ms);return timeout(ms);};
 try{
  const image=await readFile('public/media/train.webp'),video=await readFile('public/media/train-example.mp4');
  for(const [kind,data,mime] of [['image',image,'image/webp'],['video',video,'video/mp4']] as const){
   const driver=grsaiImageTransport('global','fixture-key',async(_input,opts)=>{assert.ok(opts?.signal);return new Response(new Uint8Array(data),{headers:{'content-type':mime}});});
   assert.deepEqual(await driver.download(blobUrl,kind),data);
  }
  assert.deepEqual(limits,[600_000,600_000]);
 }finally{AbortSignal.timeout=timeout;}
});

/** 存储迁移不再依赖供应商主机名，两节点的图片视频均直接下载。 */
test('两节点支持任意新HTTP(S)存储地址且不发送API Key',async()=>{
 const image=await readFile('public/media/train.webp'),video=await readFile('public/media/train-example.mp4');
 for(const node of ['cn','global'] as const){
  const driver=grsaiImageTransport(node,'fixture-key',async(input,opts)=>{
   assert.equal(opts?.redirect,'follow');const headers=new Headers(opts?.headers);assert.equal(headers.get('Authorization'),null);
   const isVideo=new URL(String(input)).pathname.endsWith('.mp4');assert.equal(headers.get('Range'),isVideo?'bytes=0-':null);
   return new Response(new Uint8Array(isVideo?video:image),{headers:{'content-type':isVideo?'video/mp4':'image/webp'}});
  });
  for(const base of ['https://new-storage.example','https://cdn.another-storage.example:8443','http://storage.example','https://file8.aitohumanize.com']){
   assert.deepEqual(await driver.download(base+'/result.webp'),image);
   assert.deepEqual(await driver.download(base+'/result.mp4','video'),video);
  }
 }
});

/** 通过真实HTTP服务验证fetch自动跟随存储跳转，不依赖模拟fetch假装重定向成功。 */
test('真实HTTP重定向可下载图片和视频且不携带服务鉴权',async()=>{
 const image=await readFile('public/media/train.webp'),video=await readFile('public/media/train-example.mp4'),seen:string[]=[];
 const server=createServer((req,res)=>{
  seen.push(req.url??'');if(req.headers.authorization){res.writeHead(401);res.end();return;}
  if(req.url?.startsWith('/redirect/')){res.writeHead(302,{Location:req.url.replace('/redirect/','/storage/')});res.end();return;}
  const isVideo=req.url?.endsWith('.mp4'),body=isVideo?video:image;
  res.writeHead(200,{'Content-Type':isVideo?'video/mp4':'image/webp','Content-Length':body.length});res.end(body);
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const driver=grsaiImageTransport('cn','fixture-key',fetch),base='http://127.0.0.1:'+address.port;
  assert.deepEqual(await driver.download(base+'/redirect/result.webp'),image);
  assert.deepEqual(await driver.download(base+'/redirect/result.mp4','video'),video);
  assert.deepEqual(seen,['/redirect/result.webp','/storage/result.webp','/redirect/result.mp4','/storage/result.mp4']);
 }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
