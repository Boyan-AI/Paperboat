import {documents} from './documents';
import {assistant} from './assistant';
import {services} from './services';
import {providerApi} from './providers';
import {assets,fixtureMedia} from './assets';
import {jobs} from './jobs';
import {usageExport} from './usage';
import {modelCatalog} from './catalog-service';
import {effectiveCatalog} from './grsai-media';
import {mediaName,type Catalog,type Job,type Quote} from '../shared/media';
import {grsaiImageTransport} from './grsai-image';
import {route,empty} from './route';
import {AppError} from './errors';
import type {Store} from './store';

/** 汇总域接口，共用 Mock 和真实服务边界。 */
export function routes(db:Store,root:string,replay?:{fetcher:typeof fetch;board?:Parameters<typeof services>[2]},allowMock=false){
  const fetcher=replay?.fetcher??fetch;
  const service=services(db,fetcher,replay?.board), providers=providerApi(db,service,fetcher,allowMock), files=assets(db,root,allowMock), catalog=modelCatalog(db);
  if(process.env.PAPERBOAT_CATALOG_URL)void catalog['catalog.refresh']({}).catch(()=>undefined);
  /** 仅使用提交时的原账户；文件随确认发出，结果链接只在主进程短暂保留。 */
  async function real(quote:Quote){
    const auth=await service.credential('grsai');
    if(!auth||auth.profile.id!==quote.profileId||auth.profile.node!==quote.node)throw new AppError('ACCOUNT_CHANGED','Grsai 账户或节点已变化');
    return grsaiImageTransport(auth.profile.node,auth.key,replay?.fetcher??fetch);
  }
  const links=new Map<string,string>();
  /** 查询已存在的任务，不发起新生成。 */
  async function queryReal(job:Job){const api=await real(job.quote);return api.query(job.remoteId!);}
  const queue=jobs(db,{
    async prepare(quote){
      const {mode,references}=quote.params;
      const mark=references.map(files.get).filter(a=>a?.origin==='mark');
      if(mark.length&&(mode!=='inpaint'||references.length!==2||mark.length!==1||mark[0]?.id!==references[1]||mark[0]?.sourceId!==references[0]))throw new AppError('INVALID_REF','原图与圈选图不匹配，请重新圈选');
      const api=await real(quote), refs=await Promise.all(references.map(files.reference));
      return async job=>{const reply=await api.submitMedia(job.quote.modelId,job.quote.params,refs);return reply.id;};
    },
    async submit(job){return `mock-${job.id}`;},
    async query(job){
      if(job.origin==='Mock'){
       // 仅隔离专项验收回放服务阶段，生产模式不接受此测试数据。
       const stage=allowMock&&process.env.PAPERBOAT_QA_EDITOR_WORKFLOW?db.get<{state:'running';progress:number}>('qa-editor-stage',job.id)?.value:undefined;
       return stage??(Date.now()-Date.parse(job.at)>=1800?'ready':'running');
      }
      if(Date.now()-Date.parse(job.at)>24*3600_000)return 'expired';
      const reply=await queryReal(job);
      if(reply.state==='download_pending'&&reply.url)links.set(job.id,reply.url);
      return {state:reply.state==='download_pending'?'ready':reply.state,credits:reply.credits,progress:reply.progress};
    },
    async download(job){
      if(job.origin==='Mock')return (await files.save(await fixtureMedia(job.quote.params.kind),job.quote.params.kind==='image'?mediaName(job.quote.params.prompt):'演示结果','Mock',job.id)).id;
      const api=await real(job.quote), kind=job.quote.params.kind;
      const cached=links.get(job.id);links.delete(job.id);
      const url=cached??(await queryReal(job)).url;
      if(!url)throw new AppError('GRSAI_DOWNLOAD','上游未返回可下载文件');
      return (await files.save(await api.download(url,kind),kind==='image'?mediaName(job.quote.params.prompt):`${job.quote.label} · 短片`,'Grsai',job.id)).id;
    },
  },id=>files.get(id)?.kind==='image',undefined,()=>service.profile('grsai'),()=>effectiveCatalog(db.get<{catalog:Catalog}>('catalog','production')?.value.catalog),allowMock);
  return {handlers:{'app.capabilities':route(empty,()=>({allowMock})),...service.handlers,...providers.handlers,...documents(db),...assistant(providers.suggest),...files.handlers,...queue.handlers,...catalog,...usageExport(db,allowMock,()=>queue.handlers['usage.list']({}))},media:files.media,stop:queue.stop};
}
