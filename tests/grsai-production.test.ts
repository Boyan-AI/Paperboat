import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {blankParams,type Job,type Catalog} from '../src/shared/media';
import {encodeMedia,effectiveCatalog,realCatalog,realCredits} from '../src/main/grsai-media';
import {grsaiImageTransport} from '../src/main/grsai-image';
import {jobs} from '../src/main/jobs';
import {openStore} from '../src/main/store';

const ref=crypto.randomUUID(), tail=crypto.randomUUID();

test('官方媒体适配区分参考生图、描述式修图、文生视频和首尾帧',()=>{
 const image={...blankParams('image'),prompt:'雨后空街'};
 assert.deepEqual(encodeMedia('nano-banana-2',image,[]),{model:'nano-banana-2',prompt:'雨后空街',aspectRatio:'1:1',replyType:'async',images:[],imageSize:'1K'});
 const edit=encodeMedia('nano-banana-2',{...image,mode:'outpaint',references:[ref]},['image-data']);
 assert.match(edit.prompt,/扩展画面/);assert.deepEqual('images' in edit&&edit.images,['image-data']);
 assert.throws(()=>encodeMedia('nano-banana-2',{...image,mode:'inpaint'},[]),/参考/);
 const video={...blankParams('video'),prompt:'玻璃窗雨滴',motion:'缓慢推进'};
 const text=encodeMedia('wan-3.0',video,[]);assert.equal('duration' in text&&text.duration,5);assert.equal(text.prompt,'玻璃窗雨滴\n缓慢推进');
 const frames=encodeMedia('wan-3.0',{...video,mode:'first_last_frames',references:[ref,tail]},['first','last']);
 assert.equal('firstFrame' in frames&&frames.firstFrame,'first');assert.equal('lastFrame' in frames&&frames.lastFrame,'last');assert.equal('images' in frames,false);
});

// 圈选编辑中原图在前、定位副本在后，且出图不应包含标注。
test('圈选修图按顺序编码两张参考图和圈内编辑指令',()=>{
 const p={...blankParams('image'),mode:'inpaint' as const,prompt:'把圈内杯子改成蓝色',references:[ref,tail]};
 const result=encodeMedia('nano-banana-2',p,['original','marked']);
 assert.deepEqual('images' in result&&result.images,['original','marked']);
 assert.match(result.prompt,/第一张是原图.*半透明红色区域.*尽量保持标注区域外.*不得保留红圈、红色覆盖/);
 assert.match(result.prompt,/把圈内杯子改成蓝色/);
});

// 对官网快照中的每个媒体型号至少验证一组可构造的请求。
test('19 个图片和 3 个视频型号均可编码，系列字段互不混用',()=>{
 assert.equal(realCatalog.models.filter(m=>m.kind==='image').length,19);
 assert.equal(realCatalog.models.filter(m=>m.kind==='video').length,3);
 for(const model of realCatalog.models){
  const c=model.capabilities;
  const result=encodeMedia(model.modelId,{...blankParams(model.kind),prompt:'合成测试',resolution:c.resolutions[0],aspect:c.aspects[0],seconds:c.minSeconds??5},[]);
  assert.equal(result.model,model.modelId);assert.equal(result.replyType,'async');
  if(model.adapter==='grsai.gpt-image'){assert.equal(result.aspectRatio,'1024x1024');assert.equal('imageSize' in result,false);}
  if(model.adapter==='grsai.minimax')assert.equal(result.aspectRatio,'landscape');
 }
 assert.throws(()=>encodeMedia('minimax-h3',{...blankParams('video'),resolution:'1080p',seconds:11},[]),/时长/);
 assert.throws(()=>encodeMedia('gpt-image-2.6',{...blankParams('image'),resolution:'4K'},[]),/清晰度/);
 const agnes=encodeMedia('agnes-video-2.5',{...blankParams('video'),resolution:'2K',aspect:'21:9'},[]);
 assert.equal('resolution' in agnes&&agnes.resolution,'2k');
});

test('真实视频协议和受限 MP4 下载可回放，不把 API Key 发给下载主机',async()=>{
 const mp4=await readFile('public/media/train-example.mp4');
 const calls:string[]=[];
 const transport=grsaiImageTransport('global','fixture-key',async(input,init)=>{
  const url=new URL(String(input));calls.push(url.pathname);
  if(url.pathname.endsWith('/generate')){const body=JSON.parse(String(init?.body));assert.equal(body.model,'wan-3.0');assert.equal(body.resolution,'480p');return Response.json({id:'remote-video'});}
  if(url.pathname.endsWith('/result'))return Response.json({id:'remote-video',status:'succeeded',usage:{credits:6000},results:[{url:'https://file1.aitohumanize.com/example.mp4'}]});
  assert.equal(new Headers(init?.headers).has('Authorization'),false);assert.equal(init?.redirect,'follow');
  return new Response(new Uint8Array(mp4),{headers:{'Content-Type':'video/mp4'}});
 });
 const sent=await transport.submitMedia('wan-3.0',{...blankParams('video'),prompt:'行进列车'},[]);
 const result=await transport.query(sent.id);
 assert.equal(result.credits,6000);assert.deepEqual(await transport.download(result.url!,'video'),mp4);
 assert.deepEqual(calls,['/v1/api/generate','/v1/api/result','/example.mp4']);
});

test('生产目录只更新已知模型费率，不能扩大协议能力',()=>{
 const remote:Catalog=structuredClone(realCatalog);remote.revision='new';remote.models[0].pricing={unit:'credits',basis:'per_output',validUntil:'2099-01-01T00:00:00Z',ratesByResolution:{'1K':750}};
 remote.models[0].capabilities.modes.push('unknown-mode');
 remote.models.push({...remote.models[0],modelId:'unknown-model'});
 const effective=effectiveCatalog(remote);
 assert.equal(effective.models.length,realCatalog.models.length);assert.ok(!effective.models.some(m=>m.modelId==='unknown-model'));assert.equal(effective.models[0].capabilities.modes.includes('unknown-mode'),false);
 assert.deepEqual(realCredits(effective.models[0],blankParams('image'),Date.now()),{credits:750,priceSource:'catalog'});
});

test('真实任务预检、账户绑定、重复确认去重、积分原地结算',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-real-job-'));const db=await openStore(root);
 let account={id:crypto.randomUUID(),node:'global' as const},sends=0,downloads=0;
 const original=account;
 const queue=jobs(db,{
  async prepare(){await delay(30);return async(job)=>{assert.equal(db.get<Job>('jobs',job.id)?.value.state,'submitted');sends++;return 'private-server-task';};},
  async submit(){throw new Error('不应静默切换 Mock');},
  async query(){return {state:'ready',credits:777};},
  async download(){downloads++;return 'local-file';},
 },()=>true,undefined,()=>account);
 try{
  const api=queue.handlers, params={...blankParams('image'),prompt:'合成测试'},draft=api['drafts.get']({kind:'image'});
  api['drafts.save']({id:draft.id,params});
  const parameters={draftId:draft.id,modelId:'nano-banana-2',real:true};
  const stale=api['jobs.quote'](parameters);account={...account,id:crypto.randomUUID()};
  await assert.rejects(api['jobs.submit']({quoteId:stale.id,confirmed:true}),/重新确认/);assert.equal(sends,0);
  account=original;
  const quote=api['jobs.quote'](parameters);assert.equal(quote.credits,1200);
  const confirm={quoteId:quote.id,confirmed:true};
  const replies=await Promise.all([api['jobs.submit'](confirm),api['jobs.submit'](confirm)]);
  assert.equal(sends,1);assert.equal(replies[0].remoteId,undefined);
  for(let n=0;n<40&&!downloads;n++)await delay(70);
  assert.equal(downloads,1);
  const [j]=api['jobs.list']({kind:'image'});assert.equal(j.state,'ready');assert.equal(j.remoteId,undefined);assert.equal(j.assetId,'local-file');
  const [usage,...extras]=api['usage.list']({});assert.equal(usage.credits,777);assert.equal(usage.state,'已确认');assert.equal(extras.length,0);
 }finally{queue.stop();db.close();await rm(root,{recursive:true,force:true});}
});
