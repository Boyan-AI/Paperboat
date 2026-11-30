import {z} from 'zod';
import {docFields,titleSchema,type Doc} from '../shared/documents';
import {route,id,empty} from './route';
import {AppError} from './errors';
import type {Store} from './store';
import type {Draft} from '../shared/media';

/** 文稿以稳定 ID 保存，只向现有写作功能开放文章记录。 */
export function documents(db:Store){
  const kind=z.literal('article');
  type Stored=Omit<Doc,'revision'|'kind'>&{kind:string;deletedAt?:string};
  /** 非文章或已删除记录拒绝访问；旧记录保留原样，不执行数据迁移。 */
  const get=(key:string):Doc=>{const row=db.get<Stored>('docs',key);if(!row||row.value.deletedAt||row.value.kind!=='article')throw new AppError('NOT_FOUND','找不到这份文稿');const {id,title,body,idea,output,acceptedOutput,target,created,updated}=row.value;return {id,kind:'article',title,body,idea,output,acceptedOutput,target,created,updated,revision:row.revision};};
  /** 仅返回未删除文章，避免历史功能数据再次出现在首页。 */
  const recent=()=>db.list<Stored>('docs').filter(x=>!x.value.deletedAt&&x.value.kind==='article').map(({value:{id,title,updated}})=>({id,kind:'article' as const,title,updated}));
  return {
    /** 首页只读合并可恢复作品，媒体使用已有草稿及仓库更新时间，不制造示例记录。 */
    'workspace.recent':route(empty,()=>[
      ...recent(),
      ...db.list<Draft&{title?:string;name?:string}>('drafts').filter(({value})=>['image','video'].includes(value.params?.kind)&&(value.title?.trim()||value.name?.trim()||value.params.prompt?.trim()||value.params.references?.length)).map(({value,updated})=>({id:value.id,kind:value.params.kind,title:value.title?.trim()?value.title:value.name?.trim()?value.name:value.params.prompt.trim()||(value.params.kind==='image'?'图像草稿':'短片草稿'),updated}))
    ].sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated)).slice(0,3)),
    'documents.recent':route(empty,()=>recent().slice(0,8)),
    'documents.list':route(z.strictObject({kind,query:z.string().max(160)}),input=>recent().filter(d=>d.kind===input.kind&&d.title.toLocaleLowerCase().includes(input.query.toLocaleLowerCase()))),
    'documents.create':route(z.strictObject({kind,title:titleSchema}),({kind,title})=>{
      const id=crypto.randomUUID(), now=new Date().toISOString();
      db.insert('docs',id,{id,title,kind,created:now,updated:now,body:'',idea:'',target:100});
      return get(id);
    }),
    // 未打开的文稿只更新名称，保留正文和旧记录附带的扩展字段。
    'documents.rename':route(z.strictObject({id,title:titleSchema}),({id,title})=>db.tx(()=>{
      const {revision,...doc}=get(id);
      if(!db.update('docs',id,{...db.get<Stored>('docs',id)!.value,...doc,title,updated:new Date().toISOString()},revision))throw new AppError('STALE','文稿已变化，请重试');
      return get(id);
    })),
    'documents.get':route(z.strictObject({id}),({id})=>get(id)),
    // 保留文稿和版本用于本机恢复；历史、首页与编辑入口均不再展示。
    'documents.remove':route(z.strictObject({id}),({id})=>db.tx(()=>{
      const {revision,...doc}=get(id);
      if(!db.update('docs',id,{...db.get<Stored>('docs',id)!.value,...doc,deletedAt:new Date().toISOString()},revision))throw new AppError('STALE','文稿已变化，请重试');
      return true;
    })),
    'documents.save':route(z.strictObject({id,revision:z.number().int().positive(),fields:docFields,checkpoint:z.boolean().optional()}),({id,revision,fields,checkpoint})=>db.tx(()=>{
      const current=get(id);
      if(JSON.stringify(fields).length>2_000_000)throw new AppError('TOO_LONG','文稿超过本版本的单稿大小限制');
      if(current.revision!==revision)throw new AppError('STALE','文稿已变化，请复制未保存内容后重新打开');
      const {revision:old,...base}=current;
      if(!db.update('docs',id,{...db.get<Stored>('docs',id)!.value,...base,...fields,updated:new Date().toISOString()},revision))throw new AppError('STALE','保存版本冲突');
      if(checkpoint)db.insert('versions',`${id}:${old}`,current);
      return get(id);
    })),
  };
}
