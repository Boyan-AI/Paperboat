import {createHash} from 'node:crypto';
import {z} from 'zod';
import {blankParams,estimate,incompatible,mediaKind,paramsSchema,type Draft,type Job,type Quote,type Usage,type Catalog} from '../shared/media';
import type {Store} from './store';
import {AppError} from './errors';
import {empty,id,route} from './route';
import {fixtureCatalog} from './catalog';
import {realCredits,realCatalog} from './grsai-media';

export type Completion={state:'pending'|'running'|'ready'|'provider_failed'|'expired'|'provider_cancelled';credits?:number;progress?:number};
export type JobDriver={submit(job:Job):Promise<string>;query(job:Job):Promise<Completion['state']|Completion>;download(job:Job):Promise<string>;prepare?(quote:Quote):Promise<(job:Job)=>Promise<string>>};
type Account={id:string;node:'global'|'cn'};
const retryable=new Set<Job['state']>(['pending','running','download_pending']);
const wait=1000;
/** 对当前草稿的固定序列化内容生成报价指纹。 */
const hash=(draft:Draft)=>createHash('sha256').update(JSON.stringify(draft)).digest('hex');

/** 媒体状态机：先记账本意图再提交；恢复只查询或下载。 */
export function jobs(db:Store,driver:JobDriver,hasImage:(id:string)=>boolean,getCatalog:()=>Catalog=()=>fixtureCatalog,account:()=>Account|undefined=()=>undefined,getProduction:()=>Catalog=()=>realCatalog,allowMock=true){
 // 验收与日常运行只见真实记录；模拟记录不删除。
 const visible=(job:Job)=>allowMock||job.origin==='Grsai';
 const quotes=new Map<string,Quote>();const running=new Set<string>(), submitting=new Map<string,Promise<Job>>(), nextPoll=new Map<string,number>();
 /** 将历史报价和查询绑定到生成时的账户与节点。 */
 const matches=(q:Quote)=>{const a=account();return q.mode==='Mock'||(!!a&&a.id===q.profileId&&a.node===q.node);};
 /** 真实积分按任务覆盖此前估算，不重复入账。 */
 function settle(job:Job,credits:number|undefined){if(job.origin!=='Grsai'||credits===undefined)return;const prior=db.get<Usage>('usage',job.id)?.value;if(prior)db.put('usage',job.id,{...prior,credits,state:'已确认',costMissing:undefined});}
 /** 查单条任务。 */
 const get=(id:string)=>{const j=db.get<Job>('jobs',id)?.value;return j&&visible(j)?j:undefined;};
 /** 按版本写回内部状态；总是保留本次检测时刻。 */
 function set(job:Job,change:Partial<Job>){const next={...job,...change,updated:new Date().toISOString()};db.put('jobs',job.id,next);return next;}
 for(const {value:j} of db.list<Job>('jobs'))if(visible(j)&&j.state==='submitted')set(j,{state:j.remoteId?'pending':'submission_unknown',note:j.remoteId?undefined:'上次提交未取得任务 ID；不会自动重发。'});
 /** 查询有上游标识的任务，或只重做下载。 */
 async function advance(job:Job){
   if(running.has(job.id)||job.paused||!retryable.has(job.state))return;
   running.add(job.id);
   try{
     if(!matches(job.quote)){set(job,{paused:true,note:'服务账户或节点已变化，无法继续查询原任务。'});return;}
     let next=job;
     if(job.state!=='download_pending'){
       if(!job.remoteId){set(job,{state:'submission_unknown',note:'未取得任务 ID；不会自动重发。'});return;}
       if(job.origin==='Grsai')nextPoll.set(job.id,Date.now()+8000);
       const response=await driver.query(job), state=typeof response==='string'?response:response.state;
       const live=get(job.id)!;
       next=db.tx(()=>{if(typeof response!=='string')settle(live,response.credits);if(['ready','provider_failed','expired','provider_cancelled'].includes(state)){const usage=db.get<Usage>('usage',live.id)?.value;if(usage?.costMissing==='pending')db.put('usage',live.id,{...usage,costMissing:'not_provided'});}return set(live,{state:state==='ready'?'download_pending':state,progress:typeof response==='string'?undefined:response.progress,note:undefined});});
       if(next.paused||next.state!=='download_pending')return;
     }
     try{const assetId=await driver.download(next);set(get(next.id)!,{assetId,state:'ready',note:undefined,paused:false});}
     // 仅保留传输层已脱敏的错误，方便恢复原任务；不写入签名地址。
     catch(error){const detail=error instanceof AppError&&/^GRSAI_(RESULT|DOWNLOAD)/.test(error.code)?error.message:'结果保存失败，可重新下载，不会再次生成。';set(get(next.id)!,{state:'download_failed',note:detail});}
   }catch{set(get(job.id)!,{note:'查询暂不可用，稍后继续查询同一任务。'});}
   finally{running.delete(job.id);}
 }
 /** 限制并发及每轮查询；仅轮询已有身份的任务。 */
 function tick(){const room=3-running.size;if(room<=0)return;const pending=db.list<Job>('jobs').map(j=>j.value).filter(j=>visible(j)&&!j.paused&&retryable.has(j.state)&&!running.has(j.id)&&(nextPoll.get(j.id)??0)<=Date.now()).sort((a,b)=>a.updated.localeCompare(b.updated));for(const job of pending.slice(0,room))void advance(job);}
 /** 对渲染层只返回当前草稿字段，兼容历史记录附带的扩展数据。 */
 const readDraft=(key:string):Draft|undefined=>{const value=db.get<Draft>('drafts',key)?.value;return value?{id:value.id,params:value.params}:undefined;};
 const timer=setInterval(tick,wait);timer.unref();
 return {stop:()=>clearInterval(timer),handlers:{
  'drafts.get':route(z.strictObject({kind:mediaKind,id:id.optional()}),({kind,id})=>{
   if(id){const d=readDraft(id);if(!d||d.params.kind!==kind)throw new AppError('NOT_FOUND','找不到草稿');return d;}
   const last=db.get<string>('draft-latest',kind)?.value;
   return (last&&readDraft(last))||{id:crypto.randomUUID(),params:blankParams(kind)};
  }),
  // 保存独立草稿并更新最近记录，历史扩展字段仅留在数据库中。
  'drafts.save':route(z.strictObject({id,params:paramsSchema}),draft=>{if(draft.params.references.some(id=>!hasImage(id)))throw new AppError('INVALID_REF','参考图不可用');db.tx(()=>{db.put('drafts',draft.id,{...db.get<Draft>('drafts',draft.id)?.value,...draft});db.put('draft-latest',draft.params.kind,draft.id);});return draft;}),
  'models.list':route(z.strictObject({params:paramsSchema,real:z.boolean().optional()}),({params,real:requested})=>{
   const real=!allowMock||requested;
   const catalog=real?getProduction():getCatalog(),now=Date.now();
   return {revision:catalog.revision,environment:catalog.environment,publishedAt:catalog.publishedAt,models:catalog.models.filter(m=>m.kind===params.kind).map(m=>{
    const reason=real&&!account()?'请先在设置中连接 Grsai 账户':Date.parse(catalog.expiresAt)<=now?'目录已过期':incompatible(m,params);
    return {id:m.modelId,label:m.label,capabilities:m.capabilities,reason,...(real?realCredits(m,params,now):{credits:estimate(m,params,now),priceSource:undefined}),...(reason?{credits:null}:{}),notes:m.notes};
   }).sort((a,b)=>Number(!!a.reason)-Number(!!b.reason)||(a.credits??Infinity)-(b.credits??Infinity))};
  }),
  'jobs.quote':route(z.strictObject({draftId:id,modelId:z.string().max(200),real:z.boolean().optional()}),({draftId,modelId,real:requested})=>{
   const real=!allowMock||requested;
   const draft=db.get<Draft>('drafts',draftId)?.value,catalog=real?getProduction():getCatalog(),now=Date.now(),model=catalog.models.find(m=>m.modelId===modelId);
   if(!draft?.params.prompt.trim()||!model)throw new AppError('QUOTE_INVALID','请填写描述并选择兼容模型');
   const a=real?account():undefined;if(real&&(!a||!driver.prepare))throw new AppError('NO_KEY','请先在设置中连接 Grsai 账户');
   const reason=incompatible(model,draft.params);if(reason||Date.parse(catalog.expiresAt)<=now)throw new AppError('QUOTE_INVALID',reason||'目录已过期');
   for(const [id,q] of quotes)if(q.expires<=now)quotes.delete(id);
   const quote:Quote={id:crypto.randomUUID(),draftId,mode:real?'Grsai':'Mock',profileId:a?.id,node:a?.node,revision:catalog.revision,modelId,label:model.label,...(real?realCredits(model,draft.params,now):{credits:estimate(model,draft.params,now)}),expires:Math.min(now+120000,Date.parse(catalog.expiresAt),model.pricing&&Date.parse(model.pricing.validUntil)>now?Date.parse(model.pricing.validUntil):Infinity),params:draft.params,hash:hash(draft)};
   quotes.set(quote.id,quote);return quote;
  }),
  'jobs.submit':route(z.strictObject({quoteId:id,confirmed:z.literal(true)}),({quoteId})=>{
   const pending=submitting.get(quoteId);if(pending)return pending;
   // 同一确认只允许一个进行中的预检和提交。
   const result=submit(quoteId).finally(()=>submitting.delete(quoteId));submitting.set(quoteId,result);return result;
  }),
  'jobs.list':route(z.strictObject({kind:mediaKind}),({kind})=>db.list<Job>('jobs').map(x=>x.value).filter(j=>visible(j)&&j.quote.params.kind===kind&&!db.get('media-record-hidden',j.id)).map(j=>({...j,remoteId:j.origin==='Grsai'?undefined:j.remoteId}))),
  'jobs.resume':route(z.strictObject({id}),({id})=>{const j=get(id);if(!j||!j.remoteId||!matches(j.quote)||!['pending','running','download_pending','download_failed'].includes(j.state))throw new AppError('CANNOT_RESUME','此任务不能自动恢复，不会重新提交');const updated=set(j,{paused:false,state:j.state==='download_failed'?'download_pending':j.state});return {...updated,remoteId:j.origin==='Grsai'?undefined:j.remoteId};}),
  'jobs.pause':route(z.strictObject({id}),({id})=>{const j=get(id);if(j&&retryable.has(j.state))set(j,{paused:true});}),
  'usage.list':route(empty,()=>db.list<Usage>('usage').map(x=>x.value).filter(x=>allowMock||x.source==='真实').map(x=>{if(x.costMissing!=='pending')return x;const job=get(x.id);return job?.remoteId&&!job.paused&&retryable.has(job.state)&&matches(job.quote)?x:{...x,costMissing:'unknown' as const};})),
 }};

 /** 在 SQLite 持久化意图之后执行唯一一次付费 POST。 */
 async function submit(quoteId:string):Promise<Job>{
   const existing=get(quoteId);if(existing)return {...existing,remoteId:existing.origin==='Grsai'?undefined:existing.remoteId};
   const quote=quotes.get(quoteId),draft=quote&&db.get<Draft>('drafts',quote.draftId)?.value;
   if(!quote||!draft||quote.expires<=Date.now()||hash(draft)!==quote.hash||!matches(quote)||quote.revision!==(quote.mode==='Grsai'?getProduction():getCatalog()).revision)throw new AppError('QUOTE_EXPIRED','参数或目录已变化，请重新确认报价');
   const send=quote.mode==='Grsai'?await driver.prepare!(quote):driver.submit.bind(driver);
   if(!matches(quote)||quote.expires<=Date.now()||quote.revision!==(quote.mode==='Grsai'?getProduction():getCatalog()).revision||hash(db.get<Draft>('drafts',quote.draftId)!.value)!==quote.hash)throw new AppError('QUOTE_EXPIRED','确认条件已变化，请重新报价');
   const now=new Date().toISOString();const job:Job={id:quote.id,quote,at:now,updated:now,state:'submitted',origin:quote.mode};
   const entry:Usage={id:job.id,at:now,service:'Grsai',source:job.origin==='Mock'?'Mock':'真实',model:quote.modelId,state:quote.credits===null?'待核对':'估算',credits:quote.credits??undefined,costMissing:job.origin==='Grsai'?'pending':'unknown',operation:draft.params.mode,profileId:quote.profileId};
   db.tx(()=>{db.insert('jobs',job.id,job);db.insert('usage',entry.id,entry);});quotes.delete(quoteId);
   try{const remoteId=await send(job);if(!remoteId)throw new Error();const saved=set(job,{state:'pending',remoteId});return {...saved,remoteId:job.origin==='Grsai'?undefined:saved.remoteId};}
   catch(error){const reason=error instanceof AppError?error.message:'未收到有效任务回执';return set(job,{state:'submission_unknown',note:`${reason}。无法确认服务是否已接收或扣费；请先核对 Grsai 服务记录，不会自动重发。`});}
 }
}
