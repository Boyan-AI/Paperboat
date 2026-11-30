import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerApi,parseCompletion} from '../src/main/providers';
import {encodeImage,decodeImage} from '../src/main/grsai-image-codec';
import {blankParams} from '../src/shared/media';
import {openStore} from '../src/main/store';

const complete=(text:string,finish_reason='stop')=>({choices:[{finish_reason,message:{content:text}}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_hit_tokens:4,prompt_cache_miss_tokens:6}});

test('DeepSeek 截断仍记录返回 token，但拒绝建议；JSON 必须有合法结构',()=>{
 let usage=0;assert.throws(()=>parseCompletion(complete('{','length'),'初稿',u=>{usage=u?.total_tokens??0;}),/达到上限.*没有写入文稿/);assert.equal(usage,15);
 const noText={choices:[{finish_reason:'stop',message:{content:null}}]};
 assert.throws(()=>parseCompletion(noText,'初稿',()=>{}),/空内容/);
 noText.choices[0].finish_reason='content_filter';
 assert.throws(()=>parseCompletion(noText,'初稿',()=>{}),/内容过滤/);
 assert.throws(()=>parseCompletion(complete('{"suggestions":[]}'),'prompt',()=>{}),/可用描述/);
 assert.equal(parseCompletion(complete('{"suggestions":[{"label":"镜头","prompt":"暖调远景"}]}'),'prompt',()=>{}).text,'暖调远景');
});

test('真实适配器使用允许主机、账号模型及独立用量，不因超时重新提交',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-provider-'));const db=await openStore(root);
 try{
  const profile={id:crypto.randomUUID(),node:'global' as const,mask:'••••test'};
  const credential={profile:()=>profile,credential:async()=>({profile,key:'fixture-only-key'}),handlers:{} as never};
  const urls:string[]=[];const fetcher:typeof fetch=async(input,init)=>{
   assert.equal(init?.redirect,'error');const url=String(input);urls.push(url);
   if(url.endsWith('/models'))return Response.json({data:[{id:'test-model'}]});
   throw new Error('synthetic timeout');
  };
  const api=providerApi(db,credential,fetcher);const input={operation:'初稿' as const,source:'纸船',idea:'',target:100};
  // 正常模式缺少真实模型时拒绝请求，不回落到模拟或访问上游。
  await assert.rejects(api.suggest(input),{code:'MODEL_REQUIRED'});assert.equal(urls.length,0);
  // 首次打开同时请求时只拉取一次；已有缓存时无需外部请求。
  const readModels=()=>api.handlers['providers.models']({refresh:false,auto:true});
  const [first,second]=await Promise.all([readModels(),readModels()]);
  assert.deepEqual(first.list,['test-model']);assert.deepEqual(second,first);assert.deepEqual(await readModels(),first);
  assert.equal(urls.length,1);
  await assert.rejects(api.suggest({...input,model:'test-model'}),/不会自动重发/);
  assert.deepEqual(urls,['https://api.deepseek.com/models','https://api.deepseek.com/chat/completions']);
  assert.equal(db.list('usage').length,1);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

// 回放 Flash 的真实请求格式，确认每次手动写作只提交一次。
test('Flash 长文保留输出预算，手动重试才再次提交',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-flash-draft-'));const db=await openStore(root);
 try{
  const profile={id:crypto.randomUUID(),node:'global' as const,mask:'fixture'};
  const credentials={profile:()=>profile,credential:async()=>({profile,key:'fixture-only-key'}),handlers:{} as never};
  let submits=0;
  const api=providerApi(db,credentials,async(url,init)=>{
   if(String(url).endsWith('/models'))return Response.json({data:[{id:'deepseek-flash'}]});
   assert.equal(String(url),'https://api.deepseek.com/chat/completions');
   const body=JSON.parse(String(init?.body));
   assert.deepEqual(body.thinking,submits===0?undefined:{type:'disabled'});assert.equal(body.max_tokens,submits===0?3000:80000);
   assert.equal(JSON.parse(body.messages[1].content).target,submits===0?1000:20000);
   assert.equal(body.response_format,undefined);
   return Response.json(++submits===1?complete('','length'):complete('旅客错过了末班车。'));
  });
  await api.handlers['providers.models']({refresh:true});
  const input={operation:'初稿' as const,source:'写一篇关于错过末班车的故事',idea:'',target:1000,model:'deepseek-flash'};
  await assert.rejects(api.suggest(input),/达到上限/);assert.equal(submits,1);
  assert.equal((await api.suggest({...input,target:20000})).text,'旅客错过了末班车。');
  assert.equal(submits,2);assert.equal(db.list('usage').length,2);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

// Grsai 文本使用生成 Key，并只接受文本型号，不读取 DeepSeek 缓存作为授权。
test('Grsai 文本请求按节点路由，记录实际服务和 token',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-grsai-text-'));const db=await openStore(root);
 try{
  const profile={id:crypto.randomUUID(),node:'cn' as const,mask:''};let calls=0;
  const credentials={profile:(p:string)=>p==='grsai'?profile:undefined,credential:async(p:string)=>p==='grsai'?{profile,key:'fixture-generation-key'}:undefined,handlers:{} as never};
  const api=providerApi(db,credentials,async(url,init)=>{
   calls++;assert.equal(String(url),'https://grsai.dakka.com.cn/v1/chat/completions');
   assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer fixture-generation-key');
   const body=JSON.parse(String(init?.body));assert.equal(body.model,'gemini-3.1-pro');assert.equal(body.stream,false);assert.match(body.messages[0].content,/纸船/);assert.equal(body.response_format,undefined);
   return Response.json(complete('远处驶来一艘纸船。'));
  });
  assert.equal((await api.handlers['providers.models']({refresh:false,provider:'grsai'})).list.length,17);
  const input={provider:'grsai' as const,operation:'初稿' as const,source:'纸船',idea:'',target:100};
  await assert.rejects(api.suggest({...input,model:'nano-banana-2'}),{code:'MODEL_UNAVAILABLE'});assert.equal(calls,0);
  assert.deepEqual(await api.suggest({...input,model:'gemini-3.1-pro'}),{source:'Grsai',text:'远处驶来一艘纸船。'});
  const [entry]=db.list<{service:string;tokens:number}>('usage');assert.equal(entry.value.service,'Grsai');assert.equal(entry.value.tokens,15);assert.equal(calls,1);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('DeepSeek 余额兼容实测新字段和旧字段，保留十进制字符串',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-balance-'));const db=await openStore(root);
 try{
  const profile={id:crypto.randomUUID(),node:'global' as const,mask:'test'};
  const credential={profile:()=>profile,credential:async()=>({profile,key:'fixture-only-key'}),handlers:{} as never};
  let field='topped_up_balance';
  const api=providerApi(db,credential,async()=>Response.json({is_available:true,balance_infos:[{currency:'CNY',total_balance:'12.30',granted_balance:'0.00',[field]:'12.30'}]}));
  for(const name of ['topped_up_balance','recharged_balance']){field=name;const value=await api.handlers['providers.balance']({provider:'deepseek',refresh:true});assert.equal(value?.items[0]?.recharged,'12.30');}
  field='unknown';assert.equal((await api.handlers['providers.balance']({provider:'deepseek',refresh:true}))?.items[0].recharged,undefined);
  assert.equal((await api.handlers['providers.balance']({provider:'deepseek'}))?.items[0]?.total,'12.30');
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

// 未绑定账户时不查询旧 Key 积分；失败时保留当前账户的上次成功值。
test('Grsai 积分只使用账户 Token，且正确识别零积分',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-grsai-credits-'));const db=await openStore(root);
 try{
  const key={id:crypto.randomUUID(),node:'global' as const,mask:''};
  let token={id:crypto.randomUUID(),node:'cn' as const,mask:''};
  let bound=false,fail=false,credits=0,calls=0;
  const credentials={profile:(p:string)=>p==='grsai'?key:p==='grsai-account'&&bound?token:undefined,credential:async(p:string)=>{assert.equal(p,'grsai-account');return {profile:token,key:'fixture-token'};},handlers:{} as never};
  const api=providerApi(db,credentials,async(input,init)=>{
   calls++;assert.equal(String(input),'https://grsai.dakka.com.cn/client/openapi/getCredits');
   assert.deepEqual(JSON.parse(String(init?.body)),{token:'fixture-token'});
   return Response.json(fail?{code:1}:{code:0,data:{credits}});
  });
  const query=(refresh:boolean)=>api.handlers['providers.balance']({provider:'grsai',refresh});
  assert.equal(await query(true),null);assert.equal(calls,0);
  bound=true;assert.equal(await query(false),null);
  const zero=await query(true);assert.equal(zero?.items[0].total,'0');assert.equal(zero?.available,false);
  credits=1234;const account=await query(true);assert.equal(account?.scope,'账户积分');assert.equal(account?.items[0].total,'1234');
  fail=true;await assert.rejects(query(true),{code:'BAD_RESPONSE'});const cached=await query(false);assert.equal(cached?.at,account?.at);assert.equal(cached?.items[0].total,'1234');
  token={...token,id:crypto.randomUUID()};assert.equal(await query(false),null);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('Grsai 布尔状态兼容，false 标记不可用且不推断维护原因',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-status-'));const db=await openStore(root);
 try{
  let status:boolean|string=true;
  const api=providerApi(db,{profile:()=>undefined,credential:async()=>undefined,handlers:{} as never},async()=>Response.json({code:0,data:{status,error:''}}));
  for(const [sample,expected] of [[true,'available'],[false,'unavailable'],['maintenance','maintenance']] as const){status=sample;const actual=await api.handlers['providers.modelStatus']({model:`sample-${sample}`});assert.equal(actual.status,expected);}
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('Grsai 待验证编解码不把缺失结果或错误 ID 当作成功',()=>{
 const p={...blankParams('image'),prompt:'山间小站'};
 assert.equal(encodeImage('nano-banana-2',p).replyType,'async');
 assert.throws(()=>encodeImage('nano-banana-2',{...p,mode:'image_to_image'}));
 assert.equal(decodeImage({id:'task'}).state,'pending');assert.throws(()=>decodeImage({id:'other',status:'running'},'task'));
 assert.throws(()=>decodeImage({id:'task',status:'succeeded'},'task'));
 assert.equal(decodeImage({id:'task',status:'succeeded',results:[{url:'https://fixture.invalid/media'}],usage:{credits:1200}},'task').credits,1200);
});

/** 并发刷新共享请求，节点变化隔离状态缓存，不向公开接口传凭据。 */
test('Grsai 模型状态按节点缓存并合并请求，未知响应不伪造可用',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-status-cache-')),db=await openStore(root);
 try{
  let node:'global'|'cn'='global',calls=0;
  const api=providerApi(db,{profile:()=>({id:'fixture',node,mask:''}),credential:async()=>undefined,handlers:{} as never},async(url,init)=>{
   calls++;assert.equal(new Headers(init?.headers).has('Authorization'),false);
   assert.equal(new URL(String(url)).host,node==='global'?'grsaiapi.com':'grsai.dakka.com.cn');
   await new Promise(resolve=>setTimeout(resolve,5));
   return Response.json(calls<=2?{code:0,data:{status:true}}:{code:-1,data:null,msg:'model not found'});
  });
  const handler=api.handlers['providers.modelStatus'];
  const values=await Promise.all([handler({model:'nano-banana-2'}),handler({model:'nano-banana-2'})]);
  assert.equal(calls,1);assert.deepEqual(values[0],values[1]);
  await handler({model:'nano-banana-2'});assert.equal(calls,1);
  node='cn';assert.equal((await handler({model:'nano-banana-2'})).status,'available');assert.equal(calls,2);
  assert.equal((await handler({model:'unknown-model'})).status,'unknown');
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

/** 描述词润色不沿用100字正文预算；截断只提示手动重试，输入与用量保留。 */
test('Flash描述词润色关闭思考并使用独立JSON预算',async()=>{
 const root=await mkdtemp(join(tmpdir(),'paperboat-prompt-fix-')),db=await openStore(root);
 try{const profile={id:crypto.randomUUID(),node:'global' as const,mask:'fixture'},credentials={profile:()=>profile,credential:async()=>({profile,key:'fixture-only-key'}),handlers:{} as never};let submits=0;
 const api=providerApi(db,credentials,async(url,init)=>{if(String(url).endsWith('/models'))return Response.json({data:[{id:'deepseek-flash'}]});const body=JSON.parse(String(init?.body));assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.max_tokens,4096);assert.equal(body.response_format,undefined);assert.match(body.messages[0].content,/只返回一段润色后的描述词/);assert.equal(JSON.parse(body.messages[1].content).context,'海边民宿，清晨，自然光');return Response.json(++submits===1?complete('', 'length'):complete(JSON.stringify({suggestions:[{label:'自然',prompt:'清晨的海边民宿，自然光透过窗户，木质家具与浅色床品，氛围安静。'}]})));});
 await api.handlers['providers.models']({refresh:true});const input={operation:'prompt' as const,source:'海边民宿，清晨，自然光',idea:'',target:100,model:'deepseek-flash'};
 await assert.rejects(api.suggest(input),/描述词润色未完整返回.*原描述已保留/);assert.equal(submits,1);assert.equal((await api.suggest(input)).text.includes('海边民宿'),true);assert.equal(submits,2);assert.equal(db.list('usage').length,2);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

/** 单段润色优先接收正文，兼容旧JSON并拒绝空或残缺信封。 */
test('描述词接收纯正文和旧格式，不要求额外label',()=>{const plain='孙悟空与林黛玉并肩站在桃花树下，古典水墨风格，柔和光线。';assert.equal(parseCompletion(complete(plain),'prompt',()=>{}).text,plain);assert.equal(parseCompletion(complete(JSON.stringify({suggestions:[{prompt:plain}]})),'prompt',()=>{}).text,plain);assert.equal(parseCompletion(complete(JSON.stringify({prompt:plain})),'prompt',()=>{}).text,plain);assert.throws(()=>parseCompletion(complete('{broken'),'prompt',()=>{}),/原描述已保留/);assert.throws(()=>parseCompletion(complete('{"suggestions":[]}'),'prompt',()=>{}),/原描述已保留/);});
