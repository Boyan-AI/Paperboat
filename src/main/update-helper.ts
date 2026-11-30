/** 独立进程仅操作本次事务的应用包；收到新程序健康回执才提交，否则恢复旧包。 */
export const updateHelper=String.raw`
const fs=require('node:fs/promises'),path=require('node:path'),cp=require('node:child_process');
const transaction=process.argv[2];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
// 所有路径由主进程创建并保存，辅助进程不接收渲染层提供的路径。
async function main(){
 const state=JSON.parse(await fs.readFile(transaction,'utf8'));
 const {target,staged,backup,oldPid,ready,version,token}=state;
 const parent=path.dirname(staged);
 if(path.dirname(backup)!==parent||path.dirname(parent)!==path.dirname(target)||!target.endsWith('.app'))throw Error('事务路径不符');
 const report=async status=>{await fs.writeFile(transaction,JSON.stringify({...state,status},null,2),{mode:0o600});};
 for(let i=0;i<600&&alive(oldPid);i++)await delay(100);
 if(alive(oldPid)){await report('old-process-running');return;}
 let moved=false,installed=false,child;
 try{
  await fs.rename(target,backup);moved=true;
  await fs.rename(staged,target);installed=true;
  await report('awaiting-startup');
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  child=cp.spawn(path.join(target,'Contents/MacOS/Paperboat'),['--paperboat-update-token='+token,'--user-data-dir='+state.root],{detached:true,stdio:'ignore',env});
  let launchError;child.on('error',error=>{launchError=error;});child.unref();
  for(let i=0;i<450;i++){
   await delay(100);if(launchError)throw launchError;
   try{const ack=JSON.parse(await fs.readFile(ready,'utf8'));if(ack.token===token&&ack.version===version&&ack.pid===child.pid){await report('completed');return;}}catch{}
   if(child.pid&&!alive(child.pid))throw Error('新版提前退出');
  }
  throw Error('新版启动未确认');
 }catch(error){
  if(child?.pid&&alive(child.pid)){
   process.kill(child.pid,'SIGTERM');for(let i=0;i<100&&alive(child.pid);i++)await delay(100);
   if(alive(child.pid))process.kill(child.pid,'SIGKILL');
  }
  if(installed)await fs.rename(target,path.join(parent,'failed.app'));
  if(moved)await fs.rename(backup,target);
  await report('rolled-back');
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const old=cp.spawn(path.join(target,'Contents/MacOS/Paperboat'),['--user-data-dir='+state.root],{detached:true,stdio:'ignore',env});old.on('error',()=>{});old.unref();
 }
}
main().catch(async error=>{try{await fs.writeFile(transaction+'.error',String(error),{mode:0o600});}catch{}process.exitCode=1;});
`;
