const {spawnSync}=require('node:child_process');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
// 用一次性数据路径启动真实桌面进程，避免修改用户工作区。
const root=mkdtempSync(join(tmpdir(),'paperboat-smoke-'));
try{
 // 四档视口及用量详情截图串行执行，保留交互断言限制并给完整截图留足时间。
 const child=spawnSync(require('electron'),['.','--paperboat-smoke'],{encoding:'utf8',timeout:process.env.PAPERBOAT_QA_SCREENSHOTS?90000:45000,env:{...process.env,PAPERBOAT_SMOKE_DATA:root}});
 process.stdout.write(child.stdout||'');process.stderr.write(child.stderr||'');
 if(child.error)throw child.error;
 if(child.status!==0||!child.stdout.includes('PAPERBOAT_DESKTOP_OK'))process.exitCode=1;
}finally{rmSync(root,{recursive:true,force:true});}
