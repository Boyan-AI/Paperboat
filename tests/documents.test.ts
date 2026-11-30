import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../src/main/store';
import {documents} from '../src/main/documents';
import {wordCount} from '../src/shared/documents';
import {blankParams} from '../src/shared/media';

/** 首页跨类型摘要只包含可恢复记录，并保持文章历史的原有边界。 */
test('首页合并媒体与文稿，排除空草稿及已删除文稿，限制最新三条',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-home-'));
 const store=await openStore(root);
 try{
  const api=documents(store);
  assert.deepEqual(api['workspace.recent']({}),[]);
  const removed=api['documents.create']({kind:'article',title:'已删除'});
  api['documents.remove']({id:removed.id});
  const article=api['documents.create']({kind:'article',title:'真实文章'});
  store.put('drafts','empty',{id:'empty',params:blankParams('image')});
  for(const [id,kind] of [['image-one','image'],['video-one','video'],['image-two','image']] as const){
   store.put('drafts',id,{id,params:{...blankParams(kind),prompt:`真实描述 ${id}`}});
  }
  const recent=api['workspace.recent']({});
  assert.equal(recent.length,3);
  assert.ok(recent.every(d=>d.id!=='empty'&&d.id!==removed.id&&Number.isFinite(Date.parse(d.updated))));
  assert.ok(recent.every((d,i)=>!i||Date.parse(recent[i-1].updated)>=Date.parse(d.updated)));
  assert.deepEqual(api['documents.list']({kind:'article',query:''}).map(d=>d.id),[article.id]);
  await new Promise(resolve=>setTimeout(resolve,2));
  store.put('drafts','named-video',{id:'named-video',name:'1',params:{...blankParams('video'),prompt:'描述不能覆盖已有作品名'}});
  assert.equal(api['workspace.recent']({}).find(d=>d.id==='named-video')?.title,'1');
  await new Promise(resolve=>setTimeout(resolve,2));
  store.put('drafts','named-video',{id:'named-video',title:'原始作品名',name:'备用名称',params:{...blankParams('video'),prompt:'描述'}});
  assert.equal(api['workspace.recent']({}).find(d=>d.id==='named-video')?.title,'原始作品名');
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});

test('文稿可同名、各自搜索、拒绝旧版本写入且重启恢复', async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-docs-'));
 try{let store=await openStore(root);let api=documents(store);
 const doc=api['documents.create']({kind:'article',title:'灯'}), other=api['documents.create']({kind:'article',title:'灯'});
 assert.notEqual(doc.id,other.id);assert.throws(()=>api['documents.create']({kind:'article',title:' '}));
 assert.equal(api['documents.list']({kind:'article',query:'灯'}).length,2);
 const {id,revision,kind,created,updated,...fields}=doc;
 assert.equal(doc.target,100);
 api['documents.save']({id,revision,fields:{...fields,body:'一句。\n第二句。'},checkpoint:true});
 assert.throws(()=>api['documents.save']({id,revision,fields}),/变化/);store.close();
 store=await openStore(root);api=documents(store);assert.equal(api['documents.get']({id}).body,'一句。\n第二句。');assert.ok(store.get('versions',`${id}:${revision}`));store.close();
 }finally{await rm(root,{force:true,recursive:true});}
});

// 确认删除不会误删同名文稿，也不会被排队中的自动保存复活。
test('删除仅影响指定文稿，重启后仍不出现在历史或最近创作',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-remove-'));
 try{
  let store=await openStore(root);let api=documents(store);
  const d=api['documents.create']({kind:'article',title:'同名'}), keep=api['documents.create']({kind:'article',title:'同名'});
  const {id,revision,kind,created,updated,...fields}=d;
  assert.equal(api['documents.remove']({id}),true);
  assert.throws(()=>api['documents.save']({id,revision,fields}),{code:'NOT_FOUND'});store.close();
  store=await openStore(root);api=documents(store);
  try{assert.deepEqual(api['documents.list']({kind:'article',query:'同名'}).map(x=>x.id),[keep.id]);assert.deepEqual(api['documents.recent']({}).map(x=>x.id),[keep.id]);assert.throws(()=>api['documents.get']({id}),{code:'NOT_FOUND'});}finally{store.close();}
 }finally{await rm(root,{force:true,recursive:true});}
});

// 历史功能记录原样留存，但现有文稿接口不能读取或修改它们。
test('旧剧本隔离且旧文章扩展字段保留，新接口拒绝结构化字段',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-legacy-'));const store=await openStore(root);
 try{
  const api=documents(store),id=crypto.randomUUID(),now=new Date().toISOString();
  const legacy={id,kind:'script',title:'旧剧本',body:'保留原文',idea:'',target:100,created:now,updated:now,characters:'旅客',scenes:[{id:crypto.randomUUID(),blocks:[],shots:[]}]};
  store.insert('docs',id,legacy);
  const before=store.get('docs',id);
  assert.deepEqual(api['documents.recent']({}),[]);
  assert.deepEqual(api['documents.list']({kind:'article',query:''}),[]);
  assert.throws(()=>api['documents.create']({kind:'script',title:'新剧本'}),{code:'INVALID_INPUT'});
  assert.throws(()=>api['documents.list']({kind:'script',query:''}),{code:'INVALID_INPUT'});
  assert.equal('documents.createScript' in api,false);
  for(const method of ['documents.get','documents.rename','documents.remove'] as const){
   assert.throws(()=>api[method](method==='documents.rename'?{id,title:'修改'}:{id}),{code:'NOT_FOUND'});
  }
  assert.throws(()=>api['documents.save']({id,revision:before!.revision,fields:{title:'修改',body:'',idea:'',target:100}}),{code:'NOT_FOUND'});
  assert.deepEqual(store.get('docs',id),before);
  const articleId=crypto.randomUUID();store.insert('docs',articleId,{...legacy,id:articleId,kind:'article'});
  const article=api['documents.get']({id:articleId});assert.equal('scenes' in article,false);assert.equal('characters' in article,false);
  const fields={title:'文章',body:'继续编辑',idea:'',target:20000};
  assert.throws(()=>api['documents.save']({id:articleId,revision:article.revision,fields:{...fields,scenes:[]}}),{code:'INVALID_INPUT'});
  api['documents.save']({id:articleId,revision:article.revision,fields});
  api['documents.rename']({id:articleId,title:'新名称'});
  api['documents.remove']({id:articleId});
  const stored=store.get<typeof legacy>('docs',articleId)!.value;
  assert.deepEqual(stored.scenes,legacy.scenes);assert.equal(stored.characters,legacy.characters);assert.equal(stored.body,'继续编辑');
  assert.deepEqual(store.get('docs',id),before);
 }finally{store.close();await rm(root,{force:true,recursive:true});}
});

// 字数统计继续兼容中文、拉丁字母与 Unicode 表情。
test('字数以 Unicode 码点计算并忽略空白',()=>assert.equal(wordCount('中 A \n🙂'),3));
