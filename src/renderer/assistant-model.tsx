import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {useModelStatus,statusLabel} from './model-status';
import {SmokeMode} from './smoke-mode';
import {call,message} from './api';

/** 将选择值拆成明确的服务和型号，避免同名模型串到另一家。 */
export function assistantSelection(value:string){
 const grsai=value.startsWith('grsai:');
 return {provider:grsai?'grsai' as const:'deepseek' as const,model:(grsai?value.slice(6):value)||undefined};
}

/** 合并已连接服务的模型；一个服务刷新失败不阻挡另一个。 */
export function AssistantModel({value,select,label='建议来源',settings=false,compact=false,onAvailability}:{value:string;select:(id:string)=>void;label?:string;settings?:boolean;compact?:boolean;onAvailability?:(ready:boolean)=>void}){
 const allowMock=useContext(SmokeMode),seq=useRef(0);
 const [items,setItems]=useState<string[]>([]),[notice,setNotice]=useState(''),[busy,setBusy]=useState(true),[configured,setConfigured]=useState('');
 /** 进入页面自动更新；离线烟测不发真实刷新请求。 */
 const load=useCallback(async()=>{
  const id=++seq.current;setBusy(true);setNotice('');
  const [deep,grsai]=await Promise.allSettled([call('providers.models',{refresh:!allowMock,auto:!allowMock}),call('providers.models',{refresh:false,provider:'grsai'})]);
  if(id!==seq.current)return;
  const next=[...(deep.status==='fulfilled'?deep.value.list:[]),...(grsai.status==='fulfilled'?grsai.value.list.map(m=>`grsai:${m}`):[])];
  setItems(next);setBusy(false);
  if(deep.status==='rejected')setNotice(`DeepSeek：${message(deep.reason)}`);
  else if(grsai.status==='rejected')setNotice(`Grsai：${message(grsai.reason)}`);
  else if(!next.length&&!allowMock)setNotice('请先在设置中连接 DeepSeek 或 Grsai。');
 },[allowMock]);
 const liveStates=useModelStatus(settings?items.filter(m=>m.startsWith('grsai:')).map(m=>m.slice(6)):configured.startsWith('grsai:')?[configured.slice(6)]:[]);
 useEffect(()=>{void load();return ()=>{seq.current++;};},[load]);
 useEffect(()=>{if(!settings&&!busy)void call('settings.get',{}).then(c=>{setConfigured(c.defaultModels.text);const id=c.defaultModels.text;const selected=items.includes(id)&&!['maintenance','unavailable'].includes(liveStates[id.slice(6)])?id:'';select(selected);onAvailability?.(!!selected||allowMock&&!id);}).catch(e=>setNotice(message(e)));},[settings,busy,items,liveStates]);
 if(!settings&&compact)return !busy&&(!value||!items.includes(value))&&(!allowMock||!!configured)?<div className="writing-model-notice" role="status"><span>{notice|| (configured?`文本模型暂不可用${statusLabel(liveStates[configured.slice(6)])}`:'未配置文本模型')}</span><button className="text-link" onClick={()=>window.dispatchEvent(new CustomEvent('paperboat-model-settings',{detail:'text'}))}>前往设置</button></div>:null;
 if(!settings)return <div className="stack"><small>{value&&items.includes(value)?`文本默认模型：${value}`:allowMock&&!configured?'离线 Mock · 不收费':busy?'正在检查文本默认模型…':`文本默认模型未配置或不可用${statusLabel(liveStates[configured.slice(6)])}，请前往设置选择。`}</small><button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('paperboat-model-settings',{detail:'text'}))}>前往设置</button></div>;
 return <div className="stack"><div className="row"><label>{label&&<span>{label}</span>}<select aria-label={label||'文本模型'} title={value?`${value.startsWith('grsai:')?'Grsai':'DeepSeek'} · ${assistantSelection(value).model}`:undefined} value={value} disabled={busy} onChange={e=>select(e.target.value)}><option value="" disabled={!allowMock}>{allowMock?'离线 Mock · 不收费':busy?'正在加载模型…':'请选择文本模型'}</option>{value&&!items.includes(value)&&<option value={value}>{value} · 不可用或已下线</option>}{items.map(m=><option key={m} value={m} disabled={m.startsWith('grsai:')&&['maintenance','unavailable'].includes(liveStates[m.slice(6)])}>{m.startsWith('grsai:')?'Grsai':'DeepSeek'} · {assistantSelection(m).model}{statusLabel(liveStates[m.slice(6)])}</option>)}</select></label></div>{notice&&<small role="status">{notice}</small>}</div>;
}

/** 在发送前明确展示实际服务与型号。 */
export function confirmAssistant(value:string){const {provider,model}=assistantSelection(value);return !model||window.confirm(`将当前建议所需的文字发送给 ${provider==='grsai'?'Grsai':'DeepSeek'}（${model}），可能产生费用。继续？`);}
