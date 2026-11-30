import {useEffect,useState} from 'react';
import {call} from './api';
export type ModelStatus='available'|'unavailable'|'maintenance'|'unknown';
/** 小批量并发只读查询，定期更新；离开页面后停止后续请求和状态写入。 */
export function useModelStatus(models:string[],enabled=true){
 const key=JSON.stringify([...new Set(models)].sort());
 const [states,setStates]=useState<Record<string,ModelStatus>>({});
 useEffect(()=>{if(!enabled)return;let active=true;const ids=JSON.parse(key) as string[];
  /** 四个工作协程共用队列，避免设置页同时请求所有型号。 */
  async function load(){let cursor=0;await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{while(active&&cursor<ids.length){const model=ids[cursor++];let status:ModelStatus='unknown';try{status=(await call('providers.modelStatus',{model})).status;}catch{}if(active)setStates(prior=>({...prior,[model]:status}));}}));}
  void load();const timer=setInterval(()=>void load(),60000);return ()=>{active=false;clearInterval(timer);};
 },[key,enabled]);return states;
}
/** 正常状态不重复追加后缀，仅对异常或未能确认的状态解释。 */
export function statusLabel(status:ModelStatus|undefined){return status==='maintenance'?' · 维护中':status==='unavailable'?' · 暂不可用':status==='unknown'?' · 状态未确认':'';}
