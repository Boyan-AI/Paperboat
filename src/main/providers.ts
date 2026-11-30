import {z} from 'zod';
import type {Store} from './store';
import type {Provider,services} from './services';
import {route,provider} from './route';
import {AppError} from './errors';
import {mockSuggestion,type Suggestion,type SuggestionInput} from './assistant';
import type {Usage} from '../shared/media';

const hosts={deepseek:'https://api.deepseek.com',global:'https://grsaiapi.com',cn:'https://grsai.dakka.com.cn'};
// 官网 2026-11-23 文本型号快照；不接受任意模型名或请求地址。
const grsaiText=['gemini-3.1-pro','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-5.6-sol','gpt-6-astra','gpt-5.6-terra','gemini-3.8-flash','gemini-3.7-flash','gemini-3.5-flash-lite','gemini-3.5-flash','gemini-3.1-flash-lite','gemini-3-flash','gemini-3-pro','gemini-2.5-flash','gemini-2.5-pro'];
const money=z.string().regex(/^\d{1,24}(?:\.\d{1,14})?$/);
// 官方当前返回 topped_up_balance；仍兼容已记录的旧字段名，且不将缺失金额当作零。
const deepAccount=z.object({currency:z.enum(['CNY','USD']),total_balance:money,granted_balance:money.optional()});
const deepBalance=z.object({is_available:z.boolean(),balance_infos:z.array(deepAccount.extend({topped_up_balance:money.optional(),recharged_balance:money.optional()})).max(10)});
const deepModels=z.object({data:z.array(z.object({id:z.string().min(1).max(200)})).max(500)});
const tokens=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const deepCompletion=z.object({choices:z.array(z.object({finish_reason:z.string(),message:z.object({content:z.string().max(100000).nullable()})})).min(1).max(4),usage:z.object({prompt_tokens:tokens,completion_tokens:tokens,total_tokens:tokens,prompt_cache_hit_tokens:tokens.optional(),prompt_cache_miss_tokens:tokens.optional()}).optional()});
const promptResult=z.strictObject({suggestions:z.array(z.object({label:z.string().trim().min(1).max(100).optional(),prompt:z.string().trim().min(1).max(8000)})).min(1).max(5)});

/** 拒绝意外跳转并限制整个回复体积，永不向渲染层返回原始服务错误。 */
export async function requestJson(fetcher:typeof fetch,url:string,init:RequestInit={},timeout=20000):Promise<unknown>{
 try{
  const res=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(timeout)});
  if(!res.ok||!res.body)throw new AppError('UPSTREAM',res.status===401||res.status===403?'供应商拒绝访问，请检查 Key 与权限':res.status===429?'供应商限流，请稍后手动重试':`供应商返回错误（${res.status}）`,res.status===429||res.status>=500);
  const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
  for(;;){const {value,done}=await reader.read();if(done)break;if((size+=value.length)>1_000_000){void reader.cancel();throw new Error();}text+=decoder.decode(value,{stream:true});}
  return JSON.parse(text+decoder.decode());
 }catch(e){if(e instanceof AppError)throw e;throw new AppError('UPSTREAM','连接超时、网络不可用或供应商响应无效；请求不会自动重发',true);}
}

/** 使用账户 Token 单次创建不设独立额度上限的专用 Key；响应不透传给渲染层。 */
export async function createGrsaiKey(fetcher:typeof fetch,node:'global'|'cn',token:string,name:string){
 const raw=await requestJson(fetcher,hosts[node]+'/client/openapi/createAPIKey',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,type:0,name,credits:0,expireTime:0})});
 const result=z.object({code:z.literal(0),data:z.object({id:z.string().min(1).max(512),key:z.string().min(5).max(512).regex(/^[\x21-\x7e]+$/)})}).safeParse(raw);
 if(!result.success)throw new AppError('GRSAI_KEY_RESPONSE','Grsai 未返回可用的 Key');
 return result.data.data;
}

/** 从已返回的用量中提取明确字段；截断的建议仍可能已计费。 */
export function parseCompletion(raw:unknown,op:SuggestionInput['operation'],usage:(value:z.infer<typeof deepCompletion>['usage'])=>void,source:'DeepSeek'|'Grsai'='DeepSeek'):Suggestion{
 const claims=z.object({usage:deepCompletion.shape.usage}).safeParse(raw);
 if(claims.success&&claims.data.usage)usage(claims.data.usage);
 const parsed=deepCompletion.safeParse(raw);
 if(!parsed.success)throw new AppError('INVALID_AI',`${source} 返回了无效建议，请核对用量后再决定是否重试`);
 const result=parsed.data.choices[0],text=result.message.content?.trim();
 if(result.finish_reason==='length'&&op==='prompt')throw new AppError('INVALID_AI',`${source} 描述词润色未完整返回，请手动重试；原描述已保留。`);
 if(result.finish_reason==='length')throw new AppError('INVALID_AI',`${source} 输出达到上限，结果未完整返回。没有写入文稿；可降低目标字数后手动重试。`);
 if(result.finish_reason==='content_filter')throw new AppError('INVALID_AI',`${source} 未返回内容（服务商内容过滤）。没有写入文稿。`);
 if(result.finish_reason!=='stop')throw new AppError('INVALID_AI',`${source} 未完整结束，没有写入文稿。请核对用量后再决定是否重试。`);
 if(!text)throw new AppError('INVALID_AI',`${source} 返回了空内容，没有写入文稿。请核对用量后再决定是否重试。`);
 const structured=text.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i,'$1');
 if(op==='prompt'){
  // 单段描述无需JSON信封；兼容旧建议格式，禁止把无效JSON直接展示成描述。
  if(/^[{\[]/.test(structured)){
   try{const value=JSON.parse(structured);const legacy=promptResult.safeParse(value);const single=z.object({prompt:z.string().trim().min(1).max(8000)}).safeParse(value);if(legacy.success)return {source,text:legacy.data.suggestions[0].prompt};if(single.success)return {source,text:single.data.prompt};}catch{/* 无效结构统一提示，原描述由界面保留。 */}
   throw new AppError('INVALID_AI','润色未返回可用描述，原描述已保留，请手动重试。');
  }
  if(structured.length>8000)throw new AppError('INVALID_AI','润色描述过长，原描述已保留，请手动重试。');
  return {source,text:structured};
 }

 return {source,text};
}

/** 真服务仅使用内置节点与当前凭据；只有隔离烟测允许模拟建议。 */
export function providerApi(db:Store,credentials:ReturnType<typeof services>,fetcher:typeof fetch=fetch,allowMock=false){
 /** 要求真实请求匹配当前账户配置。 */
 async function get(p:Provider){const c=await credentials.credential(p);if(!c)throw new AppError('NO_KEY','请先在设置中保存供应商密钥');return c;}
 /** 将验证后的模型列表绑定到当前账户。 */
 async function models(){
  const {key,profile}=await get('deepseek');
  const result=deepModels.safeParse(await requestJson(fetcher,hosts.deepseek+'/models',{headers:{Authorization:`Bearer ${key}`}}));
  if(!result.success)throw new AppError('BAD_RESPONSE','模型列表响应格式不正确');
  const list=result.data.data.map(x=>x.id);
  const value={checked:new Date().toISOString(),list:[...new Set(list)]};db.put('deepseek-models',profile.id,value);return value;
 }
 /** 账户余额独立展示；不使用余额差推算单笔消费。 */
 async function balance({provider:p}:{provider:Provider}){
   const at=new Date().toISOString();
   if(p==='grsai'){
    const auth=await credentials.credential('grsai-account');
    if(!auth)throw new AppError('CREDENTIAL_LOCKED','请重新连接 Grsai 账户');
    const raw=await requestJson(fetcher,hosts[auth.profile.node]+'/client/openapi/getCredits',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:auth.key})});
    const result=z.object({code:z.literal(0),data:z.object({credits:tokens})}).safeParse(raw);
    if(!result.success)throw new AppError('BAD_RESPONSE','Grsai 账户积分查询未成功，请确认 Token 有效');
    const {credits}=result.data.data;
    return {at,scope:'账户积分',available:credits>0,items:[{unit:'积分',total:String(credits),granted:undefined,recharged:undefined}]};
   }
   const {key}=await get(p);
   const result=deepBalance.safeParse(await requestJson(fetcher,hosts.deepseek+'/user/balance',{headers:{Authorization:`Bearer ${key}`}}));
   if(!result.success)throw new AppError('BAD_RESPONSE','DeepSeek 余额响应无法识别');
   const items=result.data.balance_infos.map(b=>({unit:b.currency,total:b.total_balance,granted:b.granted_balance,recharged:'topped_up_balance' in b?b.topped_up_balance:b.recharged_balance}));
   return {at,scope:'账户余额',available:result.data.is_available,items};
 }

 /** 独立记录请求意图与能够证实的 token，未知金额保持待核对。 */
 async function suggest(input:SuggestionInput):Promise<Suggestion>{
  if(!input.model){if(allowMock)return mockSuggestion(input);throw new AppError('MODEL_REQUIRED','请先连接 DeepSeek 或 Grsai，再选择文本模型');}
  const p=input.provider??'deepseek',source=p==='grsai'?'Grsai':'DeepSeek';
  const {key,profile}=await get(p);
  const cache=db.get<{list:string[]}>('deepseek-models',profile.id)?.value;
  if(!(p==='grsai'?grsaiText.includes(input.model):cache?.list.includes(input.model)))throw new AppError('MODEL_UNAVAILABLE','请选择当前服务可用的模型');
  const op=input.operation,structured=op==='prompt';
  const instructions=structured?`润色用户提供的图像或视频描述，保留主体、风格与约束，不添加解释。只返回一段润色后的描述词，约100至200字。不要JSON、标签、解释或Markdown围栏。`:op==='初稿'?`根据用户 requirements 中的主题、语气和要求，直接创作约 ${input.target} 字的完整正文。只输出可直接使用的正文，不输出写作建议、提纲、标题标签、开场说明或字数说明。主题明确的短输入也应直接创作；确实无法判断主题时仅回复“再补一句你想写的主题”，不要编造意图。`:'用简体中文创作，只返回正文，不输出写作建议或开场说明。';
  const id=crypto.randomUUID(),entry:Usage={id,at:new Date().toISOString(),service:source,source:'真实',profileId:profile.id,model:input.model,state:'待核对',costMissing:'not_provided',operation:op};
  db.insert('usage',id,entry);
  const url=p==='grsai'?hosts[profile.node]+'/v1/chat/completions':hosts.deepseek+'/chat/completions';
  const context=JSON.stringify({operation:op,context:input.source,requirements:input.idea,target:input.target});
  // 描述词正文使用独立输出预算，避免沿用短文目标导致截断；V4长稿保持原额度。
  const long=input.target>2000,wideModel=p==='deepseek'&&['deepseek-flash','deepseek-v4-pro'].includes(input.model);
  const maxTokens=structured?4096:wideModel&&long?input.target*4:Math.min(4096,Math.max(1000,input.target*3));
  const disableThinking=wideModel&&(long||structured);
  // Grsai 只发送官方示例确认的字段，不套用 DeepSeek 的请求参数。
  const body=p==='grsai'?{model:input.model,stream:false,messages:[{role:'user',content:`${instructions}\n\n${context}`}]}:{model:input.model,stream:false,max_tokens:maxTokens,messages:[{role:'system',content:instructions},{role:'user',content:context}],...(disableThinking?{thinking:{type:'disabled'}}:{})};
  // 长稿的非流式响应需要更长的本地等待时间；超时仍不自动重发。
  const timeout=65000+Math.max(0,input.target-2000)*45;
  const raw=await requestJson(fetcher,url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(body)},timeout);
  return parseCompletion(raw,op,u=>{if(u)db.put('usage',id,{...entry,tokens:u.total_tokens,inputTokens:u.prompt_tokens,outputTokens:u.completion_tokens,cacheHit:u.prompt_cache_hit_tokens,cacheMiss:u.prompt_cache_miss_tokens});},source);
 }
 const statusCache=new Map<string,{value:{status:'available'|'unavailable'|'unknown'|'maintenance';at:string};expires:number}>();
 const statusRequests=new Map<string,Promise<{status:'available'|'unavailable'|'unknown'|'maintenance';at:string}>>();
 const modelRequests=new Map<string,ReturnType<typeof models>>();
 const balanceInput=z.strictObject({provider,refresh:z.boolean().default(false)});
 /** 只读本账号缓存，用户主动刷新才请求供应商。 */
 async function accountBalance({provider:p,refresh}:z.output<typeof balanceInput>){const profile=credentials.profile(p==='grsai'?'grsai-account':p);if(!profile)return null;if(!refresh)return db.get<Awaited<ReturnType<typeof balance>>>('balances',profile.id)?.value??null;const next=await balance({provider:p});db.put('balances',profile.id,next);return next;}
 return {suggest,handlers:{
  // 自动加载优先用当前账号缓存；同时打开多个助手时合并同一账号的刷新。
  'providers.models':route(z.strictObject({refresh:z.boolean(),auto:z.boolean().optional(),provider:provider.optional()}),async({refresh,auto,provider:p}):Promise<{checked?:string;list:string[]}>=>{
   if(p==='grsai')return {list:credentials.profile('grsai')?[...grsaiText]:[]};
   const current=credentials.profile('deepseek');if(!current)return {list:[]};
   const cached=db.get<{list:string[];checked:string}>('deepseek-models',current.id)?.value;
   if(!refresh&&(cached||!auto))return cached??{list:[]};
   const inflight=modelRequests.get(current.id);if(inflight)return inflight;
   const pending=models().finally(()=>modelRequests.delete(current.id));modelRequests.set(current.id,pending);return pending;
  }),
  'providers.balance':route(balanceInput,accountBalance),
  'providers.modelStatus':route(z.strictObject({model:z.string().min(1).max(200)}),async({model})=>{
   const node=credentials.profile('grsai')?.node??'global';
   const cacheKey=`${node}:${model}`,cached=statusCache.get(cacheKey);if(cached&&cached.expires>Date.now())return cached.value;
   const pending=statusRequests.get(cacheKey);if(pending)return pending;
   /** 同一节点型号合并查询，短时缓存避免表单输入重复访问服务。 */
   const request=(async()=>{
    const raw=await requestJson(fetcher,hosts[node]+'/client/common/getModelStatus?'+new URLSearchParams({model}));
    const result=z.object({code:z.literal(0),data:z.object({status:z.union([z.boolean(),z.enum(['available','maintenance'])])})}).safeParse(raw);
    const value=result.success?result.data.data.status:undefined;
    // false只说明当前不可用，不推断维护、下线或账户权限原因。
    const status=value===true?'available' as const:value===false?'unavailable' as const:value??'unknown' as const;
    const next={status,at:new Date().toISOString()};statusCache.set(cacheKey,{value:next,expires:Date.now()+30000});return next;
   })().finally(()=>statusRequests.delete(cacheKey));statusRequests.set(cacheKey,request);return request;
  }),
 }};
}
