import {z} from 'zod';
import type {Catalog} from '../shared/media';
import type {Store} from './store';
import {fixtureCatalog,validateCatalog} from './catalog';
import {empty,route} from './route';
import {AppError} from './errors';
import {effectiveCatalog} from './grsai-media';

type Snapshot={catalog:Catalog;etag?:string;modified?:string;checked:string};

/** 目录地址由发布环境配置，不接受桥接传入任意网址。 */
export function modelCatalog(db:Store){
 const configured=process.env.PAPERBOAT_CATALOG_URL;
 /** 设置页展示生成实际使用的目录，包括内置回退；不把缓存里的未知模型列为可用。 */
 function status(){
  const snapshot=db.get<Snapshot>('catalog','production')?.value;
  const active=effectiveCatalog(snapshot?.catalog);
  return {configured:!!configured,revision:active.revision,checked:snapshot?.checked,models:active.models.map(m=>({label:m.label,id:m.modelId,kind:m.kind,ready:m.ready,capabilities:m.capabilities,note:`${m.kind==='image'?'图像':'短片'}${m.ready?'':' · 暂不可用'}`})),fixture:fixtureCatalog.revision};
 }
 return {
  'catalog.status':route(empty,status),
  'catalog.refresh':route(empty,async()=>{
   if(!configured)throw new AppError('CATALOG_ADDRESS','未配置正式目录地址；离线 Mock 目录仍可用');
   const url=z.url({protocol:/^https$/}).safeParse(configured);if(!url.success)throw new AppError('CATALOG_ADDRESS','正式目录地址必须使用 HTTPS');
   const target=new URL(url.data);if(target.username||target.password)throw new AppError('CATALOG_ADDRESS','目录地址不能包含凭据');
   const last=db.get<Snapshot>('catalog','production')?.value;
   try{
    const headers=new Headers();if(last?.etag)headers.set('If-None-Match',last.etag);if(last?.modified)headers.set('If-Modified-Since',last.modified);
    const response=await fetch(target,{headers,redirect:'error',signal:AbortSignal.timeout(10_000)});
    const checked=new Date().toISOString();if(response.status===304&&last){db.put('catalog','production',{...last,checked});return status();}
    if(!response.ok||!response.body)throw new Error();
    const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
    for(;;){const {done,value}=await reader.read();if(done)break;if((size+=value.length)>1_000_000){void reader.cancel();throw new Error();}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();
    const catalog=validateCatalog(JSON.parse(text),'production');if(Date.parse(catalog.expiresAt)<=Date.now()||Date.parse(catalog.publishedAt)>Date.now()+60000)throw new Error();
    db.put('catalog','production',{catalog,checked,etag:response.headers.get('etag')??undefined,modified:response.headers.get('last-modified')??undefined});return status();
   }catch{throw new AppError('BAD_CATALOG','刷新目录失败，保留最近有效快照',true);}
  }),
 };
}
