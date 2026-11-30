import {useEffect,useState} from 'react';
import {call,message} from './api';

/** 更新入口复用设置页布局，明确显示检查、网络失败和下载安装状态。 */
export function Updates(){
  const [status,setStatus]=useState<Awaited<ReturnType<typeof call<'updates.status'>>>>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState(false);
  useEffect(()=>{let active=true;const refresh=()=>void call('updates.status',{}).then(value=>{if(active)setStatus(value);}).catch(e=>{if(active)setError(message(e));});refresh();const timer=setInterval(refresh,1000);return ()=>{active=false;clearInterval(timer);};},[]);
  const result=status?.result;
  const labels={'no-release':'暂未发布正式版本',latest:'已是最新版',available:`发现新版本 ${result?.version??''}`,unsupported:'暂不支持本机平台或架构','network-error':'无法获取更新，请检查网络后重试'};
  /** 手动检查始终允许重试，运行中的请求禁止重复点击。 */
  async function check(){setBusy(true);setError('');setConfirm(false);try{const result=await call('updates.check',{});setStatus(prior=>({current:prior?.current??'',phase:prior?.phase??'idle',lastCheck:prior?.lastCheck,result}));}catch(e){setError(message(e));}finally{setBusy(false);}}
  /** 安装前就地确认退出与重启，下载失败保留当前应用并恢复操作入口。 */
  async function install(){setBusy(true);setError('');try{await call('updates.install',{});}catch(e){setError(message(e));setBusy(false);setConfirm(false);}}
  return <section className="settings-section"><h2>软件更新</h2><p className="muted">当前版本 {status?.current??'正在读取…'} · 运行期间每天自动检查一次</p>{status?.lastCheck&&<p className="muted">上次检查：{new Date(status.lastCheck).toLocaleString('zh-CN')}</p>}<p role="status">{busy?({idle:'正在检查…',downloading:'正在下载更新…',verifying:'正在校验并准备安装…',restarting:'即将重启纸舟…'}[status?.phase??'idle']):result?labels[result.state]:'尚未检查更新'}</p>{error&&<p role="alert" className="notice">{error}</p>}<div className="actions"><button disabled={busy} onClick={()=>void check()}>检查更新</button>{result?.state==='available'&&!confirm&&<button disabled={busy} onClick={()=>setConfirm(true)}>下载并更新</button>}</div>{confirm&&<div><p>更新将退出并重新打开纸舟。文稿、设置和媒体会保留，旧版应用留作回退。</p><div className="actions"><button className="primary" disabled={busy} onClick={()=>void install()}>确认更新并重启</button><button disabled={busy} onClick={()=>setConfirm(false)}>取消</button></div></div>}</section>;
}
