import {useEffect,useState} from 'react';
import {call,message} from './api';
import './home-services.css';
import {groupedCredits} from './home-format';

type Profiles=Awaited<ReturnType<typeof call<'settings.get'>>>['profiles'];
type Balance=Awaited<ReturnType<typeof call<'providers.balance'>>>;
const providers=['deepseek','grsai'] as const;

/** 每次进入首页重新读取连接状态，仅展示两个服务的余额摘要。 */
export function HomeServices({openUsage}:{openUsage:()=>void}){
 const [profiles,setProfiles]=useState<Profiles>(),[error,setError]=useState('');
 useEffect(()=>{
  let active=true;
  void call('settings.get',{}).then(config=>{if(active)setProfiles(config.profiles);}).catch(e=>{if(active)setError(message(e));});
  return ()=>{active=false;};
 },[]);
 return <section className="panel stack home-services" aria-labelledby="home-services-title"><div className="home-panel-heading"><h2 id="home-services-title">服务余额</h2><button onClick={openUsage}>查看用量 →</button></div><dl className="home-service-list">{providers.map(provider=><HomeServiceBalance key={provider} provider={provider} configured={profiles?.some(p=>p.provider===provider&&p.configured)} error={error}/>)}</dl></section>;
}

/** 复用账户余额查询；失败保留带标记的缓存，卸载后的响应不再写回。 */
function HomeServiceBalance({provider,configured,error}:{provider:typeof providers[number];configured?:boolean;error:string}){
 const [value,setValue]=useState<Balance>(null),[busy,setBusy]=useState(true),[notice,setNotice]=useState('');
 useEffect(()=>{
  if(!configured)return;
  let active=true,fresh=false;
  setBusy(true);setValue(null);setNotice('');
  void call('providers.balance',{provider}).then(cached=>{if(active&&!fresh)setValue(cached);}).catch(()=>undefined);
  void call('providers.balance',{provider,refresh:true}).then(next=>{if(active){fresh=true;setValue(next);if(!next?.items.length)setNotice('余额未获取');}}).catch(e=>{if(active)setNotice(message(e));}).finally(()=>{if(active)setBusy(false);});
  return ()=>{active=false;};
 },[provider,configured]);
 const disconnected=configured===false,hasBalance=configured&&!!value?.items.length;
 const failed=!!error||(!busy&&!!notice),name=provider==='deepseek'?'DeepSeek':'Grsai';
 const detail=hasBalance?`${notice?'上次成功查询':'更新于'}：${new Date(value!.at).toLocaleString()}${notice?`；${notice}`:''}`:error||notice||undefined;
 return <div className="home-service-row" data-provider={provider} data-disconnected={disconnected||undefined}>
  <dt>{name}{configured&&!busy&&!notice&&<small className="home-connected">已连接</small>}</dt><dd aria-live="polite" aria-busy={configured===undefined?!error:configured&&busy} title={detail}>
   {disconnected?<span className="home-service-error">未连接</span>:hasBalance?<><strong>{value!.items.map(item=>`${provider==='grsai'?groupedCredits(item.total):item.total} ${item.unit}`).join(' / ')}</strong>{notice&&<small>（上次）</small>}</>:<span className={failed?'home-service-error':'muted'}>{error?'连接状态未获取':failed?'余额查询失败':'正在查询…'}</span>}
  </dd>
 </div>;
}
