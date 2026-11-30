import {text} from 'node:stream/consumers';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../src/main/store';
import {providerApi} from '../src/main/providers';
import type {services} from '../src/main/services';
import type {SuggestionInput} from '../src/main/assistant';
import type {Usage} from '../src/shared/media';

/** 使用合成素材验证现有适配器；不打印密钥、响应原文或账户余额。 */
async function verify(){
 const key=(await text(process.stdin)).trim();
 if(!/^[\x21-\x7e]{5,512}$/.test(key))throw new Error('未取得测试凭据');
 const root=await mkdtemp(join(tmpdir(),'paperboat-deepseek-qa-'));
 const db=await openStore(root);
 const profile={id:crypto.randomUUID(),node:'global' as const,mask:'测试'};
 const credential={profile:()=>profile,credential:async()=>({profile,key}),handlers:{} as ReturnType<typeof services>['handlers']};
 const balanceOnly=process.argv.includes('--balance-only');
 const grsaiRead=process.argv.includes('--grsai-read');
 const api=providerApi(db,credential,async(input,init)=>{
  const result=await fetch(input,init);
  if(grsaiRead&&result.ok&&String(input).startsWith('https://grsaiapi.com/client/common/getModelStatus?')){
   const raw=await result.clone().json() as {code?:unknown;data?:unknown};
   const shape=raw.data&&typeof raw.data==='object'?Object.fromEntries(Object.entries(raw.data).map(([k,v])=>[k,typeof v==='boolean'||typeof v==='number'?v:typeof v])):typeof raw.data;
   console.log('Grsai 状态形状：',JSON.stringify({code:typeof raw.code==='number'?raw.code:typeof raw.code,data:shape}));
  }
  if(balanceOnly&&result.ok&&String(input)==='https://api.deepseek.com/user/balance'){
   // 只报告字段类型与数值格式，不披露金额或账户数据。
   const raw=await result.clone().json() as {is_available?:unknown;balance_infos?:unknown};
   console.log('余额形状：',JSON.stringify({availability:typeof raw.is_available,items:Array.isArray(raw.balance_infos)?raw.balance_infos.map(item=>Object.fromEntries(Object.entries(item??{}).map(([k,v])=>[k,k==='currency'&&typeof v==='string'&&/^[A-Z]{3}$/.test(v)?v:typeof v==='string'?`string:${/^-?\d+(?:\.\d+)?$/.test(v)?v.startsWith('-')?'signed-decimal':'decimal':'other'}`:typeof v]))):typeof raw.balance_infos}));
  }
  return result;
 });
 let failures=0;
 try{
  if(grsaiRead){
   try{const balance=await api.handlers['providers.balance']({provider:'grsai',refresh:true});console.log(`Grsai Key 积分：${balance?.items.length?'结构校验通过':'未知'}`);}
   catch(error){failures++;console.log(`Grsai Key 积分：${error instanceof Error?error.message:'未知'}`);}
   try{const modelStatus=await api.handlers['providers.modelStatus']({model:'nano-banana-2'});console.log(`Grsai 模型状态：${modelStatus.status}`);if(modelStatus.status==='unknown')failures++;}
   catch(error){failures++;console.log(`Grsai 模型状态：${error instanceof Error?error.message:'未知'}`);}
   if(failures)process.exitCode=1;
   return;
  }
  const models=await api.handlers['providers.models']({refresh:true});
  const model=['deepseek-v4-flash','deepseek-chat'].find(id=>models.list.includes(id))??models.list.find(id=>/flash|chat/i.test(id));
  if(!model)throw new Error('模型列表没有可识别的低成本文本模型');
  console.log(`模型列表：${models.list.length} 项；测试模型：${model}`);
  try{const balance=await api.handlers['providers.balance']({provider:'deepseek',refresh:true});console.log(`余额响应：${balance?.items.length??0} 个币种；可用：${balance?.available??false}`);}
  catch(error){failures++;console.log(`余额失败：${error instanceof Error?error.message:'未知'}`);}
  const operations:SuggestionInput['operation'][]=balanceOnly?[]:['初稿','prompt'];
  for(const operation of operations){
   try{const result=await api.suggest({model,operation,source:'外景 · 山间车站 · 清晨\n一辆列车驶入车站。旅客挥手。',idea:'虚构测试素材。用极短内容，只返回一个必要项目。',target:40});
    if(result.source!=='DeepSeek'||!result.text)throw new Error('没有验证通过的真实建议');
    console.log(`${operation}：通过`);
   }catch(error){failures++;console.log(`${operation}：失败（${error instanceof Error?error.message:'未知'}）`);}
  }
  const usage=db.list<Usage>('usage').map(row=>row.value);
  console.log(`请求记录 ${usage.length} 条；记录实际 token 的响应 ${usage.filter(x=>x.tokens!==undefined).length} 条（${usage.reduce((sum,x)=>sum+(x.tokens??0),0)} token）`);
  if(failures)process.exitCode=1;
 }finally{db.close();await rm(root,{recursive:true,force:true});}
}

void verify().catch(error=>{console.error(error instanceof Error?error.message:'联调失败');process.exitCode=1;});
