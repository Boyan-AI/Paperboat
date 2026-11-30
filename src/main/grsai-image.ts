import {setTimeout as delay} from 'node:timers/promises';
import {AppError} from './errors';
import {encodeImage,decodeImage} from './grsai-image-codec';
import {requestJson} from './providers';
import {encodeMedia} from './grsai-media';
import type {Params} from '../shared/media';

const nodes={global:'https://grsaiapi.com',cn:'https://grsai.dakka.com.cn'} as const;
const formats=new Set(['image/png','image/jpeg','image/webp']);
const limit=24*1024*1024;

/** 文生图候选传输层；未注册生产 IPC，由显式注入的传输进行回放测试。 */
export function grsaiImageTransport(node:keyof typeof nodes,apiKey:string,fetcher:typeof fetch){
 const base=nodes[node], headers={Authorization:`Bearer ${apiKey}`};
 /** 直接下载接口返回的HTTP(S)地址并跟随存储跳转，保留十分钟超时和文件完整性检查。 */
 async function downloadOnce(link:string,kind:Params['kind']){
   const max=kind==='video'?128*1024*1024:limit;
   try{
    const url=new URL(link);
    if(!['http:','https:'].includes(url.protocol))throw new AppError('GRSAI_RESULT_URL','结果下载需要HTTP或HTTPS地址');
    // 对短片请求从第一个字节到结尾；只接受完整的响应，不把局部内容入库。
    const res=await fetcher(url,{headers:kind==='video'?{Range:'bytes=0-'}:undefined,redirect:'follow',signal:AbortSignal.timeout(10 * 60_000)});
    const mime=res.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()??'';
    // 输出固定原因与数字状态，不记录临时链接或供应商响应正文。
    const partial=kind==='video'&&res.status===206;
    if(res.status!==200&&!partial)throw new AppError('GRSAI_DOWNLOAD_HTTP',`结果下载返回 HTTP ${res.status}`,res.status===429||res.status>=500);
    const range=partial?/^bytes 0-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')??''):null;
    const total=range?Number(range[2]):0;
    if(partial&&(!range||!Number.isSafeInteger(total)||total<=0||Number(range[1])!==total-1))throw new AppError('GRSAI_DOWNLOAD_RANGE','短片响应未覆盖完整文件',true);
    if(total>max||Number(res.headers.get('content-length'))>max)throw new AppError('GRSAI_DOWNLOAD_SIZE','结果文件超过下载上限');
    if(!res.body)throw new AppError('GRSAI_DOWNLOAD_EMPTY','下载响应没有文件内容',true);
    if(kind==='video'?mime!=='video/mp4':!formats.has(mime))throw new AppError('GRSAI_DOWNLOAD_TYPE','下载响应的媒体类型不受支持');
    const reader=res.body.getReader();const buffers:Uint8Array[]=[];let size=0;
    for(;;){
     const {done,value}=await reader.read();if(done)break;
     if((size+=value.byteLength)>max){void reader.cancel().catch(()=>undefined);throw new AppError('GRSAI_DOWNLOAD_SIZE','结果文件超过下载上限');}
     buffers.push(value);
    }
    if(partial&&size!==total)throw new AppError('GRSAI_DOWNLOAD_RANGE','短片响应长度与完整文件不符',true);
    const data=Buffer.concat(buffers,size);
    const format=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':data[0]===255&&data[1]===216&&data[2]===255?'image/jpeg':data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'?'image/webp':'';
    if((kind==='video'?data.toString('ascii',4,8)==='ftyp'?'video/mp4':'':format)!==mime)throw new AppError('GRSAI_DOWNLOAD_TYPE','下载文件内容与声明的媒体类型不一致');
    return data;
   }catch(error){if(error instanceof AppError)throw new AppError(error.code,`${error.message}；不会重新提交生成`,error.retriable);const detail=error as {name?:string;cause?:{code?:string};code?:string};const raw=detail.cause?.code??detail.code;const code=raw&&/^[A-Z_0-9]{1,40}$/.test(raw)?raw:detail.name==='TimeoutError'||detail.name==='AbortError'?'TIMEOUT':'CONNECTION_INTERRUPTED';throw new AppError('GRSAI_DOWNLOAD_NETWORK',`下载连接失败（${code}），可重试下载；不会重新提交生成`,true);}
 }
 return {
  /** 只发一次生成请求，失败交给持久化任务判断，不在传输层重试。 */
  async submit(model:string,params:Params){
   const body=encodeImage(model,params);
   return decodeImage(await requestJson(fetcher,`${base}/v1/api/generate`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)},60_000));
  },
  /** 提交已由任务队列验证参数、绑定账户并确认费用的真实媒体任务。 */
  async submitMedia(model:string,params:Params,references:string[]){
   const body=encodeMedia(model,params,references);
   return decodeImage(await requestJson(fetcher,`${base}/v1/api/generate`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)},60_000));
  },
  /** 以已保存的上游 ID 查询原任务，拒绝串单。 */
  async query(id:string){
   return decodeImage(await requestJson(fetcher,`${base}/v1/api/result?${new URLSearchParams({id})}`,{headers}),id);
  },
  /** 只重试读取已有结果，绝不重发生成；格式错误和不可恢复HTTP状态立即返回。 */
  async download(link:string,kind:Params['kind']='image'){
   for(let attempt=0;attempt<2;attempt++){try{return await downloadOnce(link,kind);}catch(error){if(attempt||!(error instanceof AppError)||!error.retriable||!['GRSAI_DOWNLOAD_NETWORK','GRSAI_DOWNLOAD_HTTP'].includes(error.code))throw error;await delay(500);}}
   throw new AppError('GRSAI_DOWNLOAD_NETWORK','下载未完成，可手动重试下载',true);
  },
 };
}
