import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {call,message} from './api';
import {useModelStatus,statusLabel} from './model-status';
import {SmokeMode} from './smoke-mode';
type Settings=Awaited<ReturnType<typeof call<'settings.get'>>>;
type Key=keyof Settings['defaultModels'];
type Option={id:string;label:string;ready:boolean};
const labels:Record<Key,string>={text:'文本模型',imageGenerate:'生成图片',imageEdit:'编辑图片',video:'视频模型'};
/** 默认模型集中选择并即时保存，服务失败独立反馈，不替用户自动选择。 */
export function DefaultModels({config,reload}:{config:Settings;reload:()=>void}){
 const mock=useContext(SmokeMode),request=useRef(0),saving=useRef(false);
 const [catalog,setCatalog]=useState<Awaited<ReturnType<typeof call<'catalog.status'>>>>();
 const [texts,setTexts]=useState<Option[]>([]),[errors,setErrors]=useState<string[]>([]),[loading,setLoading]=useState(true);
 const [values,setValues]=useState(config.defaultModels),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const deep=config.profiles.some(p=>p.provider==='deepseek'&&p.configured),grsai=config.profiles.some(p=>p.provider==='grsai'&&p.configured);
 /** 独立读取已连接服务及现有媒体目录，重试保留当前选择。 */
 const load=useCallback(async()=>{
  const seq=++request.current;setLoading(true);setErrors([]);
  const result=await Promise.allSettled([
   deep?call('providers.models',{refresh:!mock,auto:!mock}):Promise.resolve({list:[] as string[]}),
   grsai?call('providers.models',{refresh:false,provider:'grsai'}):Promise.resolve({list:[] as string[]}),
   grsai?call('catalog.status',{}):Promise.resolve(undefined),
  ]);
  if(seq!==request.current)return;
  const [d,g,c]=result;
  setTexts([...(d.status==='fulfilled'?d.value.list.map(id=>({id,label:`DeepSeek · ${id}`,ready:true})):[]),...(g.status==='fulfilled'?g.value.list.map(id=>({id:`grsai:${id}`,label:`Grsai · ${id}`,ready:true})):[])]);
  setCatalog(c.status==='fulfilled'?c.value:undefined);
  setErrors(result.flatMap((r,i)=>r.status==='rejected'?[`${['DeepSeek 文本','Grsai 文本','图像与视频'][i]}：${message(r.reason)}`]:[]));setLoading(false);
 },[deep,grsai,mock]);
 useEffect(()=>{void load();return ()=>{request.current++;};},[load]);
 useEffect(()=>setValues(config.defaultModels),[config.defaultModels]);
 useEffect(()=>{if(loading)return;const target=sessionStorage.getItem('model-settings-target');if(target){document.getElementById(`default-${target}`)?.focus();sessionStorage.removeItem('model-settings-target');}},[loading]);
 const states=useModelStatus([...(catalog?.models.map(m=>m.id)??[]),...texts.filter(m=>m.id.startsWith('grsai:')).map(m=>m.id.slice(6))],grsai);
 /** 串行保存单项变更，成功反馈，失败恢复已保存选择。 */
 async function save(key:Key,value:string){
  if(saving.current)return;saving.current=true;setBusy(true);setNotice('');
  const prior=values;setValues({...prior,[key]:value});
  try{const latest=await call('settings.get',{});const next={...latest.defaultModels,[key]:value};await call('settings.set',{defaultModels:next});setValues(next);setNotice('已保存');reload();}
  catch(e){setValues(prior);setNotice(`保存失败：${message(e)}`);}
  finally{saving.current=false;setBusy(false);}
 }
 /** 按用途筛选，保留失效旧值供用户识别并重新选择。 */
 function selector(key:Key){
  const items:Option[]=key==='text'?texts:(catalog?.models.filter(m=>key==='video'?m.kind==='video':m.kind==='image'&&m.capabilities.modes.includes(key==='imageGenerate'?'text_to_image':'image_to_image')).map(m=>({id:m.id,label:m.label,ready:m.ready}))??[]);
  const connected=key==='text'?deep||grsai:grsai,current=values[key];
  return <select id={`default-${key}`} aria-label={labels[key]} value={current} disabled={busy||loading||!connected} onChange={e=>void save(key,e.target.value)}><option value="">请选择模型</option>{current&&!items.some(m=>m.id===current)&&<option value={current}>{current} · 不可用或已下线</option>}{items.map(m=>{const state=states[m.id.replace(/^grsai:/,'')];return <option key={m.id} value={m.id} disabled={!m.ready||state==='unavailable'||state==='maintenance'}>{m.label}{m.ready?statusLabel(state):' · 暂不可用'}</option>;})}</select>;
 }
 return <section className="settings-section default-models" aria-labelledby="default-models-heading"><h2 id="default-models-heading">默认模型</h2><div className="default-model-card">
  <div className="default-model-group"><h3><label htmlFor="default-text">文本</label></h3><div className="default-model-control">{selector('text')}{!deep&&!grsai&&<small>请先在上方连接 DeepSeek 或 Grsai。</small>}</div></div>
  <div className="default-model-group"><h3>图像</h3><div className="default-model-fields">{(['imageGenerate','imageEdit'] as const).map(key=><div className="default-model-row" key={key}><label htmlFor={`default-${key}`}>{labels[key]}</label>{selector(key)}</div>)}</div></div>
  <div className="default-model-group"><h3><label htmlFor="default-video">视频</label></h3><div className="default-model-control">{selector('video')}</div></div>
  {!grsai&&<small className="default-model-message">请先在上方连接 Grsai，再选择图像和视频模型。</small>}
  {loading&&<small role="status">正在加载模型…</small>}{errors.length>0&&<div className="default-model-message" role="status"><span>{errors.join('；')}</span><button type="button" className="text-link" disabled={loading} onClick={()=>void load()}>重试</button></div>}
  <span className="default-model-feedback" role="status" aria-live="polite">{busy?'正在保存…':notice}</span>
 </div></section>;
}
