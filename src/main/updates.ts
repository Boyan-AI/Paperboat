import {app} from 'electron';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,writeFile,realpath,access} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {checkRelease,downloadRelease,type UpdateResult} from './update-release';
import {updateHelper} from './update-helper';
import {route,empty} from './route';
import {AppError} from './errors';
import type {Store} from './store';

const execute=promisify(execFile);

/** 应用路径以正在运行的可执行文件为准，支持桌面重命名和用户迁移安装目录。 */
export function runningBundle(){return dirname(dirname(dirname(process.execPath)));}

/** 包内标识、版本和架构必须与受信清单一致，校验失败不退出旧应用。 */
export async function validateBundle(bundle:string,version:string,checkSource=true){
  if(await realpath(bundle)!==resolve(bundle))throw new Error('应用包不能为符号链接');
  const plist=join(bundle,'Contents/Info.plist');
  const value=async(key:string)=>(await execute('/usr/libexec/PlistBuddy',['-c',`Print :${key}`,plist])).stdout.trim();
  if(await value('CFBundleIdentifier')!=='studio.paperboat.desktop'||await value('CFBundleShortVersionString')!==version||await value('CFBundleExecutable')!=='Paperboat')throw new Error('应用标识或版本不符');
  const arch=(await execute('/usr/bin/lipo',['-archs',join(bundle,'Contents/MacOS/Paperboat')])).stdout.trim();
  if(arch!=='arm64')throw new Error('应用架构不符');
  if(checkSource){const pack=JSON.parse(await readFile(join(bundle,'Contents/Resources/app.asar/package.json'),'utf8'));
  if(pack.name!=='paperboat'||pack.version!==version)throw new Error('源码版本不符');}
}

/** 从只读 DMG 暂存完整应用，目标和回退都位于安装目录所在卷，不接触用户数据。 */
export async function prepareInstall(dmg:string,version:string,root:string,target=runningBundle()){
  if(process.platform!=='darwin'||process.arch!=='arm64'||!target.endsWith('.app'))throw new Error('当前安装位置不支持更新');
  if(await realpath(target)!==resolve(target))throw new Error('安装路径不能为符号链接');
  await access(dirname(target),constants.W_OK);
  const work=await mkdtemp(join(dirname(target),'.paperboat-update-'));
  const staged=join(work,'new.app'),backup=join(work,'rollback.app'),mount=join(work,'mount');
  await mkdir(mount,{mode:0o700});
  await execute('/usr/bin/hdiutil',['verify',dmg],{timeout:120_000});
  await execute('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,dmg],{timeout:120_000});
  try{
    // Electron 会缓存 ASAR 文件描述符；仅在暂存副本读取源码版本，保证镜像可正常卸载。
    await validateBundle(join(mount,'Paperboat.app'),version,false);
    await execute('/usr/bin/ditto',[join(mount,'Paperboat.app'),staged],{timeout:120_000});
    await validateBundle(staged,version);
  }finally{await execute('/usr/bin/hdiutil',['detach',mount],{timeout:60_000});}
  const token=randomUUID(),stateRoot=join(root,'updates',token);
  await mkdir(stateRoot,{recursive:true,mode:0o700});
  const ready=join(stateRoot,'ready.json'),transaction=join(stateRoot,'transaction.json'),helper=join(stateRoot,'helper.cjs');
  await writeFile(helper,updateHelper,{mode:0o600});
  await writeFile(transaction,JSON.stringify({target,staged,backup,oldPid:process.pid,ready,version,token,root,status:'prepared'},null,2),{mode:0o600});
  return {helper,transaction,backup};
}

/** 新程序打开数据库并加载界面后确认健康；回执仅写入该用户数据目录的已存在事务。 */
export async function acknowledgeUpdate(root:string){
  const token=process.argv.find(arg=>arg.startsWith('--paperboat-update-token='))?.split('=')[1];
  if(!token||!/^[-a-f0-9]{36}$/.test(token))return;
  const directory=join(root,'updates',token),state=JSON.parse(await readFile(join(directory,'transaction.json'),'utf8'));
  if(state.token!==token||state.version!==app.getVersion()||resolve(state.target)!==runningBundle())throw new Error('升级启动回执不符');
  await writeFile(join(directory,'ready.json'),JSON.stringify({token,version:app.getVersion(),pid:process.pid}),{mode:0o600});
}

/** 每24小时检查一次，仅在运行期间调度；只下载用户主动确认的更新。 */
export function updates(db:Store,root:string,enabled:boolean){
  let result:UpdateResult|undefined,busy=false,checking:Promise<UpdateResult>|undefined;
  let phase:'idle'|'downloading'|'verifying'|'restarting'='idle';
  /** 合并自动和手动检查，避免同时访问远端；自动检查时间跨重启保留。 */
  function check(){
    if(checking)return checking;
    checking=checkRelease(app.getVersion()).then(value=>{result=value;db.put('updates','last-check',{at:Date.now()});return value;}).finally(()=>{checking=undefined;});return checking;
  }
  /** 自动失败也等待下一周期，手动重试不受周期限制。 */
  function daily(){const at=db.get<{at:number}>('updates','last-check')?.value.at??0;if(Date.now()-at>=86400_000)void check().catch(()=>undefined);}
  if(enabled)daily();
  const timer=enabled?setInterval(daily,60_000):undefined;timer?.unref();
  return {handlers:{
    'updates.status':route(empty,()=>({current:app.getVersion(),result,phase,lastCheck:db.get<{at:number}>('updates','last-check')?.value.at})),
    'updates.check':route(empty,()=>{if(enabled)return check();result={state:'unsupported'};return Promise.resolve(result);}),
    'updates.install':route(empty,async()=>{
      if(!enabled||busy||result?.state!=='available')throw new AppError('UPDATE_UNAVAILABLE','请先检查可用更新');
      busy=true;
      try{
        const candidate=await check();if(candidate.state!=='available')throw new Error('更新已变化，请重新检查');
        const directory=join(root,'updates');await mkdir(directory,{recursive:true,mode:0o700});
        const download=await mkdtemp(join(directory,'download-'));
        phase='downloading';
        const dmg=await downloadRelease(candidate,join(download,'package.dmg'));
        phase='verifying';
        const prepared=await prepareInstall(dmg,candidate.version!,root);
        const helper=spawn(process.execPath,[prepared.helper,prepared.transaction],{detached:true,stdio:'ignore',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
        await new Promise<void>((resolve,reject)=>{helper.once('spawn',resolve);helper.once('error',reject);});helper.unref();
        phase='restarting';setTimeout(()=>app.quit(),300);return {restarting:true};
      }catch{throw new AppError('UPDATE_FAILED','更新未完成，当前版本仍保留。请检查网络、磁盘权限后重试。',true);}
      finally{busy=false;if(phase!=='restarting')phase='idle';}
    }),
  },stop(){if(timer)clearInterval(timer);}};
}
