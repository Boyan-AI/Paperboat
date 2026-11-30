import {chmod,mkdir,open,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {text} from 'node:stream/consumers';
import {z} from 'zod';
import {grsaiImageTransport} from '../src/main/grsai-image';
import {AppError} from '../src/main/errors';
import {blankParams} from '../src/shared/media';

const dir='.paperboat-probe', journal=join(dir,'job.json');
const state=z.object({at:z.string(),id:z.string().min(1).max(200).optional()});
const model='nano-banana-2';

/** 先持久化提交意图，再最多发送一次付费请求。恢复命令只使用持久化的 ID。 */
async function run(){
 const mode=process.argv[2];
 if(process.stdin.isTTY||!['submit','resume'].includes(mode)||process.argv.length!==3)throw new AppError('USAGE','请按 README 使用隐藏输入，将专用 Key 通过标准输入传入，再选择 submit 或 resume。');
 const key=(await text(process.stdin)).trim();
 if(!/^[\x21-\x7e]{5,512}$/.test(key))throw new AppError('INVALID_KEY','没有读取到格式有效的专用测试 Key。');
 const client=grsaiImageTransport('global',key,fetch);
 let result:Awaited<ReturnType<typeof client.query>>;
 if(mode==='submit'){
  await mkdir(dir,{recursive:true,mode:0o700});await chmod(dir,0o700);
  let handle;try{handle=await open(journal,'wx',0o600);}catch{throw new AppError('EXISTS','已有提交记录；不会重复提交。若有任务 ID，请用 resume 查询。');}
  const at=new Date().toISOString();
  try{await handle.writeFile(JSON.stringify({at}));await handle.sync();}finally{await handle.close();}
  result=await client.submit(model,{...blankParams('image'),prompt:'一只纸船漂在平静的池塘上，清晨自然光，简洁构图。'});
  const next=await open(join(dir,'job.next'),'wx',0o600);
  try{await next.writeFile(JSON.stringify({at,id:result.id}));await next.sync();}finally{await next.close();}
  await rename(join(dir,'job.next'),journal);
 }else{
  const known=state.parse(JSON.parse(await readFile(journal,'utf8')));
  if(!known.id)throw new AppError('SUBMISSION_UNKNOWN','本地没有上游任务 ID；请先核对官方记录。不会再次提交。');
  result=await client.query(known.id);
 }
 console.log(`状态：${result.state}；积分：${result.credits??'上游未返回'}`);
 if(result.state==='download_pending'&&result.url){const image=await client.download(result.url);const ext=image[0]===137?'png':image[0]===255?'jpg':'webp';const path=join(dir,`result.${ext}`);try{await writeFile(path,image,{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}console.log(`下载完成：${path}`);}
}

void run().catch(e=>{console.error(e instanceof AppError?e.message:'本机联调操作失败；没有自动重发。请核对任务记录后再决定下一步。');process.exitCode=1;});
