import {app} from 'electron';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,writeFile,stat,chmod} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {openStore} from '../src/main/store';
import {checkRelease,downloadRelease} from '../src/main/update-release';
import {prepareInstall} from '../src/main/updates';

const execute=promisify(execFile);
/** 等待真实进程/磁盘状态，所有验收文件均保留在项目out内。 */
async function until<T>(fn:()=>Promise<T>,timeout=60_000){const deadline=Date.now()+timeout;while(Date.now()<deadline){try{const value=await fn();if(value)return value;}catch{}await new Promise(r=>setTimeout(r,200));}throw Error('等待验收状态超时');}
/** 通过原生终止事件正常退出指定PID，避免同标识桌面应用受到影响。 */
async function quit(pid:number){await execute('/usr/bin/osascript',['-l','JavaScript','-e',`ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate;`]);}
/** 使用真实完整DMG测试生产查询、传输、校验、安装和回滚；仅传输层离线回放。 */
async function run(){
 const base=resolve('out/update-20261201'),source=join(base,'baseline-verified/mac-arm64/Paperboat.app'),dmg=join(base,'final-verified/Zhizhou-0.5.13-mac-arm64.dmg');
 const bytes=(await stat(dmg)).size,hash=createHash('sha256').update(await readFile(dmg)).digest('hex'),name='Zhizhou-0.5.13-mac-arm64.dmg';
 const manifest={schema:1,version:'0.5.13',artifacts:[{platform:'darwin',arch:'arm64',name,size:bytes,sha256:hash}]};
 const prefix='https://github.com/Boyan-AI/Paperboat/releases/download/v0.5.13/';
 const fetcher:typeof fetch=async input=>String(input).endsWith('/latest')?Response.json({tag_name:'v0.5.13',draft:false,prerelease:false,assets:[{name:'paperboat-update.json',size:300,browser_download_url:prefix+'paperboat-update.json'},{name,size:bytes,browser_download_url:prefix+name,digest:'sha256:'+hash}]}):String(input).endsWith('.json')?Response.json(manifest):new Response(Readable.toWeb(createReadStream(dmg)) as ReadableStream<Uint8Array>,{headers:{'content-length':String(bytes)}});
 const evidence=[];
 for(const failure of [false,true]){
  const directory=await mkdtemp(join(base,'qa',failure?'rollback-':'success-'));
  const root=join(directory,'data'),target=join(directory,'迁移后的纸舟.app');await execute('/usr/bin/ditto',[source,target]);
  const db=await openStore(root);db.put('qa','preserved',{document:'升级数据保留验证',setting:'sea'});db.close();await mkdir(join(root,'media'),{recursive:true});await writeFile(join(root,'media','preserved.txt'),'保留用户媒体');
  const old=spawn(join(target,'Contents/MacOS/Paperboat'),['--user-data-dir='+root],{stdio:'ignore'});assert.ok(old.pid);
  // 确认旧版确实在运行，且未因单实例锁提前退出。
  await new Promise(r=>setTimeout(r,2500));assert.equal(old.exitCode,null);
  const result=await checkRelease('0.5.12','darwin','arm64',fetcher);assert.equal(result.state,'available');
  const download=join(directory,'download.dmg');await downloadRelease(result,download,fetcher);
  const prepared=await prepareInstall(download,'0.5.13',root,target),state=JSON.parse(await readFile(prepared.transaction,'utf8'));state.oldPid=old.pid;await writeFile(prepared.transaction,JSON.stringify(state));
  if(failure)await chmod(join(state.staged,'Contents/MacOS/Paperboat'),0o000);
  const helper=spawn(process.execPath,[prepared.helper,prepared.transaction],{stdio:'inherit',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
  await quit(old.pid!);
  const completed=await until(async()=>{const value=JSON.parse(await readFile(prepared.transaction,'utf8'));return ['completed','rolled-back'].includes(value.status)?value:undefined;},90_000);
  assert.equal(completed.status,failure?'rolled-back':'completed');
  const preserved=await openStore(root);assert.deepEqual(preserved.get('qa','preserved')?.value,{document:'升级数据保留验证',setting:'sea'});preserved.close();assert.equal(await readFile(join(root,'media','preserved.txt'),'utf8'),'保留用户媒体');
  const version=(await execute('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',join(target,'Contents/Info.plist')])).stdout.trim();assert.equal(version,failure?'0.5.12':'0.5.13');
  if(!failure){const ack=JSON.parse(await readFile(state.ready,'utf8'));await quit(ack.pid);}
  else{const processes=(await execute('/bin/ps',['-axo','pid=,command='])).stdout.split('\n');for(const row of processes){if(row.includes(join(target,'Contents/MacOS/Paperboat'))&&!row.includes('Helper')){const pid=Number(row.trim().split(/\s+/)[0]);if(pid)await quit(pid);}}}
  evidence.push({case:failure?'startup-failure-rollback':'upgrade',status:completed.status,version,transaction:prepared.transaction,bytes,sha256:hash,transport:'offline metadata and real DMG stream',helperPid:helper.pid});
 }
 await writeFile(join(base,'qa','acceptance.json'),JSON.stringify(evidence,null,2));await writeFile(join(base,'paperboat-update.json'),JSON.stringify(manifest,null,2));console.log('PAPERBOAT_REAL_UPDATE_AND_ROLLBACK_OK');
}
void app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1);});
