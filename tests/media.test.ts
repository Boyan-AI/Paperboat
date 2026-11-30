import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openStore} from '../src/main/store';
import {jobs,type JobDriver} from '../src/main/jobs';
import {fixtureCatalog,validateCatalog} from '../src/main/catalog';
import {blankParams,estimate,incompatible,mediaName} from '../src/shared/media';

test('目录拒绝重复编号与环境错配，按清晰度限制筛选并报价',()=>{
 const c=structuredClone(fixtureCatalog);assert.throws(()=>validateCatalog(c,'production'));c.models.push(c.models[0]);assert.throws(()=>validateCatalog(c,'fixture'));
 const video=fixtureCatalog.models[1],params={...blankParams('video'),resolution:'1080p',seconds:10};
 assert.equal(incompatible(video,params),'');assert.equal(estimate(video,params,Date.now()),30000);
 assert.match(incompatible(video,{...params,seconds:11}),/时长/);assert.match(incompatible(video,{...params,mode:'image_to_video'}),/参考/);
});

test('无 ID 超时不会重发；有 ID 的下载失败重启后只重下并留一条账目',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-jobs-'));
 let submit=0,query=0,download=0;
 const driver:JobDriver={async submit(){if(++submit===1)throw new Error('timeout');return 'remote';},async query(){query++;return 'ready';},async download(){if(++download===1)throw new Error('disk');return 'local';}};
 let db=await openStore(root);let engine=jobs(db,driver,()=>true),api=engine.handlers;
 try{
  const draft=api['drafts.get']({kind:'image'});api['drafts.save']({...draft,params:{...draft.params,prompt:'小站'}});
  const quote=()=>api['jobs.quote']({draftId:draft.id,modelId:'fixture-image'});
  const first=quote();const a=await api['jobs.submit']({quoteId:first.id,confirmed:true});assert.equal(a.state,'submission_unknown');
  assert.throws(()=>api['jobs.resume']({id:a.id}),/不能自动恢复/);assert.equal((await api['jobs.submit']({quoteId:first.id,confirmed:true})).id,a.id);
  const second=quote();const b=await api['jobs.submit']({quoteId:second.id,confirmed:true});
  await until(()=>api['jobs.list']({kind:'image'}).some(j=>j.id===b.id&&j.state==='download_failed'));
  engine.stop();db.close();db=await openStore(root);engine=jobs(db,driver,()=>true);api=engine.handlers;
  api['jobs.resume']({id:b.id});await until(()=>api['jobs.list']({kind:'image'}).some(j=>j.id===b.id&&j.state==='ready'));
  assert.equal(submit,2);assert.equal(query,1);assert.equal(download,2);assert.equal(api['usage.list']({}).length,2);
  const old=quote();api['drafts.save']({...draft,params:{...draft.params,prompt:'改过'}});await assert.rejects(api['jobs.submit']({quoteId:old.id,confirmed:true}),/已变化/);
 }finally{engine.stop();db.close();await rm(root,{recursive:true,force:true});}
});

// 旧镜头草稿继续作为独立媒体草稿编辑，历史关联仅留在持久记录中。
test('历史媒体草稿可恢复和报价，保存拒绝旧关联参数且不破坏原记录',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-legacy-media-')),db=await openStore(root);
 const engine=jobs(db,{async submit(){throw Error('不应提交');},async query(){throw Error('不应查询');},async download(){throw Error('不应下载');}},()=>true);
 try{
  const api=engine.handlers,id=crypto.randomUUID(),params={...blankParams('image'),prompt:'山间小站'};
  const owner={docId:crypto.randomUUID(),sceneId:crypto.randomUUID(),shotId:crypto.randomUUID()};
  db.put('drafts',id,{id,params,owner});db.put('draft-latest','image',id);
  assert.deepEqual(api['drafts.get']({kind:'image'}),{id,params});
  assert.deepEqual(api['drafts.get']({kind:'image',id}),{id,params});
  assert.throws(()=>api['drafts.save']({id,params,owner}),{code:'INVALID_INPUT'});
  const saved=api['drafts.save']({id,params:{...params,prompt:'清晨小站'}});assert.equal('owner' in saved,false);
  assert.deepEqual(db.get<{owner:typeof owner}>('drafts',id)?.value.owner,owner);
  const quote=api['jobs.quote']({draftId:id,modelId:'fixture-image'});assert.equal('owner' in quote,false);assert.equal(quote.params.prompt,'清晨小站');
 }finally{engine.stop();db.close();await rm(root,{recursive:true,force:true});}
});

/** 限时等待状态机异步落盘。 */
async function until(check:()=>boolean){for(let n=0;n<100;n++){if(check())return;await delay(35);}throw new Error('等待任务状态超时');}

/** 描述前缀命名保留中文与Unicode字符，空白和旧空描述可回退。 */
test('媒体名称取描述词前40字',()=>{assert.equal(mediaName('  海边民宿\n自然光  '),'海边民宿 自然光');assert.equal(mediaName('春'.repeat(41)),'春'.repeat(40)+'…');assert.equal(mediaName('🛶'.repeat(40)),'🛶'.repeat(40));assert.equal(mediaName('   ','旧名称'),'旧名称');});
