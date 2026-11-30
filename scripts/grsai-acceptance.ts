import {mkdir,open,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {text} from 'node:stream/consumers';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {grsaiImageTransport} from '../src/main/grsai-image';
import {blankParams,type Params} from '../src/shared/media';
import {AppError} from '../src/main/errors';

const folder='.paperboat-probe/acceptance-020';
const cases=[
 {name:'reference-image',model:'nano-banana-2',kind:'image',mode:'image_to_image',prompt:'以参考图的山间车站为灵感，生成一张清晨氛围的全新风景图。',ref:true},
 {name:'describe-edit',model:'nano-banana-2',kind:'image',mode:'inpaint',prompt:'把参考图中的天空改成日落暖橙色，尽量保留其他内容。',ref:true},
 {name:'text-video',model:'wan-3.0',kind:'video',mode:'text_to_video',prompt:'一只纸船漂过安静的水面，固定镜头，无字幕。',ref:false},
 {name:'reference-video',model:'wan-3.0',kind:'video',mode:'image_to_video',prompt:'保持参考图的山间车站构图，树叶在微风中轻轻摇动，固定镜头。',ref:true},
] as const;
const state=z.object({at:z.string(),id:z.string().optional(),state:z.string(),credits:z.number().optional(),downloadError:z.string().optional()});
type State=z.infer<typeof state>;
const fixtureId='00000000-0000-4000-8000-000000000001';

/** 先落盘意图，再提交一次。命令重复也只查询原任务。 */
async function verify(){
 const key=(await text(process.stdin)).trim();if(!/^[\x21-\x7e]{5,512}$/.test(key))throw new AppError('KEY','未取得本轮授权凭据');
 if(process.argv.length>3||process.argv[2]&&process.argv[2]!=='resume')throw new AppError('USAGE','只支持默认验收或 resume');
 const resume=process.argv[2]==='resume';
 const client=grsaiImageTransport('global',key,fetch);
 const image=await readFile('public/media/train.webp');const reference=`data:image/webp;base64,${image.toString('base64')}`;
 await mkdir(folder,{recursive:true,mode:0o700});
 const outstanding=new Map<typeof cases[number],State>();
 /** 原子更新日志，签名 URL 不进入日志。 */
 async function record(name:string,value:State){const temp=join(folder,`${name}.${crypto.randomUUID()}.tmp`);await writeFile(temp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});await rename(temp,join(folder,`${name}.json`));}
 /** 以可复用的文件名保存已校验的结果，不覆盖原件。 */
 async function resultFile(c:typeof cases[number],url:string){
  const data=await client.download(url,c.kind);const ext=c.kind==='video'?'mp4':data[0]===137?'png':data[0]===255?'jpg':'webp';
  const path=join(folder,`${c.name}.${ext}`);try{await writeFile(path,data,{flag:'wx',mode:0o600,flush:true});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  console.log(`${c.name}: 下载通过 (${ext}, ${data.length} bytes)`);
 }
 /** 只报告已归类的供应商错误，不打印原始请求或响应。 */
 function errorText(e:unknown){return e instanceof AppError?`${e.code} ${e.message}`:'本机读写或校验失败';}
 for(const c of cases){
  const path=join(folder,`${c.name}.json`);
  let log:State|undefined;
  try{log=state.parse(JSON.parse(await readFile(path,'utf8')));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  if(log){if(log.state==='ready'||log.state==='provider_failed'||!log.id){console.log(`${c.name}: 已有记录 ${log.state}；积分 ${log.credits??'未知'}（不重发）`);continue;}outstanding.set(c,log);continue;}
  if(resume)continue;
  log={at:new Date().toISOString(),state:'submission_unknown'};
  const handle=await open(path,'wx',0o600);
  try{await handle.writeFile(JSON.stringify(log));await handle.sync();}finally{await handle.close();}
  const params:Params={...blankParams(c.kind),mode:c.mode,prompt:c.prompt,seconds:c.kind==='video'?5:1,references:c.ref?[fixtureId]:[]};
  try{
   const reply=await client.submitMedia(c.model,params,c.ref?[reference]:[]);
   log={...log,id:reply.id,state:reply.state,credits:reply.credits};await record(c.name,log);
   console.log(`${c.name}: 提交 ${reply.state}；积分 ${reply.credits??'未返回'}`);
   if(reply.state==='provider_failed')continue;
   outstanding.set(c,log);
  }catch(e){console.log(`${c.name}: 未取得 ID，保留意图，不重发；${errorText(e)}`);}
 }
 // 每类任务并行查询一次/轮，最长约六分钟；超时可用 resume 继续查询。
 for(let attempt=0;outstanding.size&&attempt<28;attempt++){
  if(attempt)await delay(12000);
  await Promise.all([...outstanding].map(async([c,log])=>{
   try{
    const result=await client.query(log.id!);
    const next={...log,state:result.state,credits:result.credits??log.credits};
    if(next.state!==log.state||next.credits!==log.credits){await record(c.name,next);console.log(`${c.name}: 查询 ${next.state}；积分 ${next.credits??'未返回'}`);}
    outstanding.set(c,next);
    if(result.state==='provider_failed'){outstanding.delete(c);return;}
    if(result.state==='download_pending'&&result.url){
     outstanding.delete(c);
     try{await resultFile(c,result.url);await record(c.name,{...next,state:'ready',downloadError:undefined});}catch(e){
      // 保留已归类的诊断，后续可直接从日志检查，无需访问终端历史。
      const downloadError=errorText(e);await record(c.name,{...next,downloadError});console.log(`${c.name}: 只可恢复下载；${downloadError}`);
     }
    }
   }catch(e){console.log(`${c.name}: 查询暂未成功；${errorText(e)}`);}
  }));
 }
 if(outstanding.size)console.log(`尚未终结 ${outstanding.size} 个任务，只能 resume，不会再次提交。`);
}
void verify().catch(e=>{console.error(e instanceof AppError?e.message:'验收脚本未完成，保留现有任务状态。');process.exitCode=1;});
