import {useContext,useEffect,useRef,useState} from 'react';
import {blankParams,type Quote,type Job} from '../shared/media';
import {originalAspect,localTaskState} from '../shared/local-edit';
import {call,message} from './api';
import {Modal} from './modal';
import {SmokeMode} from './smoke-mode';
import {useModelStatus,statusLabel} from './model-status';

type Props={source:string;selection:readonly unknown[];getMask:()=>HTMLCanvasElement|null;refresh:()=>Promise<void>;size:{width:number;height:number;source:string};job?:Job;onSubmitted:(job:Job)=>void;continueEditing:(id:string)=>void};
/** 将最终选区定位副本与用户描述交给现有生成队列，不改变原图或其他工作区草稿。 */
export function LocalEditGeneration({source,selection,getMask,refresh,size,job,onSubmitted,continueEditing}:Props){
 const real=!useContext(SmokeMode),[prompt,setPrompt]=useState(''),[aspect,setAspect]=useState(''),[resolution,setResolution]=useState('1K');
 const [catalog,setCatalog]=useState<Awaited<ReturnType<typeof call<'models.list'>>>>(),[selected,setSelected]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[phase,setPhase]=useState(''),[quote,setQuote]=useState<Quote>();
 const lock=useRef(false),version=useRef(0),lastMark=useRef<{source:string;selection:readonly unknown[];id:string}|undefined>(undefined);
 const initialized=useRef('');
 const task=localTaskState(job),pending=task.pending||busy;
 const params={...blankParams('image'),mode:'inpaint' as const,prompt,aspect:aspect||'1:1',resolution,references:[source,source]},model=catalog?.models.find(m=>m.id===selected);
 const statuses=useModelStatus(selected?[selected]:[],real),status=statuses[selected],blocked=status==='maintenance'||status==='unavailable';
 /** 来源和选区版本变化后，旧报价不可继续确认；参数改变也须重新报价。 */
 useEffect(()=>{version.current++;setQuote(undefined);},[source,selection,prompt,aspect,resolution,real,status,selected]);
 /** 离开工作区后，未完成的本地准备结果不可恢复成可确认报价。 */
 useEffect(()=>()=>{version.current++;},[]);
 /** 换图不继承上一张图的修改描述。 */
 useEffect(()=>{setPrompt('');setAspect('');setError('');initialized.current='';lastMark.current=undefined;},[source]);
 /** 与图生图共用默认修图模型及主进程能力校验，保留不兼容参数供用户调整。 */
 useEffect(()=>{let active=true;setCatalog(undefined);void Promise.all([call('models.list',{params,real}),call('settings.get',{})]).then(([models,settings])=>{if(active){setCatalog(models);setSelected(settings.defaultModels.imageEdit);}}).catch(e=>{if(active)setError(message(e));});return ()=>{active=false;};},[source,aspect,resolution,real]);
 /** 原图比例支持时自动沿用；不支持时保持未选状态，绝不静默改成方图。 */
 useEffect(()=>{if(!model||size.source!==source||size.width<=1||size.height<=1)return;const key=source+':'+selected+':'+size.width+':'+size.height+':'+model.capabilities.aspects.join(',');if(initialized.current===key)return;initialized.current=key;setAspect(originalAspect(size.width,size.height,model.capabilities.aspects));if(!model.capabilities.resolutions.includes(resolution))setResolution(model.capabilities.resolutions[0]??'');},[source,selected,model?.capabilities.aspects.join(','),size.width,size.height,size.source]);
 /** 从遮罩实际alpha判断非空，避免全部擦除后仍提交一个空选区。 */
 function hasSelection(canvas:HTMLCanvasElement){const ctx=canvas.getContext('2d');if(!ctx)return false;const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;for(let i=3;i<data.length;i+=4)if(data[i])return true;return false;}
 /** 保留孔洞和多区域，以半透明红色标注最终选区；定位副本最多1700px，原图独立发送。 */
 async function createMark(canvas:HTMLCanvasElement){
  const img=new Image();img.src=`/local/${source}`;await img.decode();const scale=Math.min(1,1700/Math.max(img.naturalWidth,img.naturalHeight));
  const overlay=document.createElement('canvas');overlay.width=canvas.width;overlay.height=canvas.height;const mask=overlay.getContext('2d');if(!mask)throw Error('无法读取选区');mask.drawImage(canvas,0,0);mask.globalCompositeOperation='source-in';mask.fillStyle='rgba(255,0,0,0.4)';mask.fillRect(0,0,overlay.width,overlay.height);
  const output=document.createElement('canvas');output.width=Math.round(img.naturalWidth*scale);output.height=Math.round(img.naturalHeight*scale);const ctx=output.getContext('2d');if(!ctx)throw Error('无法生成圈选指示图');ctx.drawImage(img,0,0,output.width,output.height);ctx.drawImage(overlay,0,0,output.width,output.height);
  const blob=await new Promise<Blob|null>(resolve=>output.toBlob(resolve,'image/png'));if(!blob)throw Error('无法编码圈选指示图');return call('assets.mark',{sourceId:source,png:new Uint8Array(await blob.arrayBuffer())});
 }
 /** 一次点击只准备报价；只有确认弹窗的明确操作才提交线上生成。 */
 async function estimate(){
  if(lock.current||task.pending||task.unknown||!aspect||!resolution||!prompt.trim()||!model||model.reason||blocked)return;const canvas=getMask();if(!canvas||!hasSelection(canvas)){setError('请先圈选要修改的区域');return;}
  lock.current=true;setBusy(true);setPhase('准备确认…');setError('');const current=version.current;
  try{let mark=lastMark.current;if(mark?.source!==source||mark.selection!==selection){const saved=await createMark(canvas);mark={source,selection,id:saved.id};if(version.current!==current)return;lastMark.current=mark;}
   const draft={id:crypto.randomUUID(),params:{...params,prompt:prompt.trim(),references:[source,mark.id]}};await call('drafts.save',draft);const result=await call('jobs.quote',{draftId:draft.id,modelId:selected,real});if(version.current===current)setQuote(result);
  }catch(e){if(version.current===current)setError(message(e));}finally{lock.current=false;setBusy(false);}
 }
 /** 复用同一报价防重复提交；结果由共用任务记录刷新，原图与选区继续保留。 */
 async function submit(){if(!quote||lock.current)return;lock.current=true;setBusy(true);setError('');const confirmed=quote,current=version.current;setPhase('提交中…');setQuote(undefined);try{const submitted=await call('jobs.submit',{quoteId:confirmed.id,confirmed:true});onSubmitted(submitted);await refresh();}catch(e){if(version.current===current)setError(message(e));}finally{lock.current=false;setBusy(false);}}
 const unavailable=!catalog?'正在加载修图模型…':!selected?'请先配置默认修图模型':!model?'默认修图模型不可用':blocked?`默认模型${statusLabel(status)}`:model.reason||'';
 /** 只有仍需用户重选时显示错误，已选可用画幅即解除提示。 */
 const original=originalAspect(size.width,size.height,model?.capabilities.aspects??[]),badOriginal=!!model&&size.width>1&&!original&&!model.capabilities.aspects.includes(aspect);
 /** 下载失败仅恢复原任务下载，不再次生成或收费。 */
 async function resume(){if(!job||lock.current)return;lock.current=true;setBusy(true);setPhase('恢复中…');try{await call('jobs.resume',{id:job.id});await refresh();}catch(e){setError(message(e));}finally{lock.current=false;setBusy(false);}}
 return <div className="stack local-edit-generation">
  <label>修改描述<textarea aria-label="局部修改描述" placeholder="移除木屋，补齐麦田，保留道路和石墙" maxLength={8000} value={prompt} disabled={pending} onChange={e=>setPrompt(e.target.value)}/></label>
  <div className="row local-edit-size"><label>画幅<select aria-label="局部修图画幅" disabled={pending||!model} value={aspect} onChange={e=>setAspect(e.target.value)}><option value="" disabled>请选择画幅</option>{model?.capabilities.aspects.map(v=><option key={v} value={v}>{v===original?`原图比例（${v}）`:v}</option>)}</select>{badOriginal&&<small className="field-error">当前模型不支持原图比例，请选择可用画幅</small>}</label><label>清晰度<select aria-label="局部修图清晰度" disabled={pending||!model} value={resolution} onChange={e=>setResolution(e.target.value)}>{model?.capabilities.resolutions.map(v=><option key={v}>{v}</option>)}</select></label></div>
  <button className={task.ready?'':'primary'} disabled={pending||task.unknown||task.download||!selection.length||!prompt.trim()||!aspect||!!unavailable} onClick={()=>void estimate()}>{busy?phase:task.pending?'生成中':task.ready?'再次生成':task.failed?'重试生成':'生成修改结果'}</button>
  {job&&<section className={`local-task-state ${task.ready?'is-complete':''}`} aria-live="polite" aria-label="本次修改状态"><strong>{task.ready&&<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7 12 3 3 7-7"/></svg>}{task.label}</strong>{task.pending&&<><progress aria-label="生成进度" max="100" value={job.progress}/><small>{job.progress!==undefined?`${job.progress}% · `:''}{job.paused?'查询已暂停':task.label}</small></>}{job.note&&<small>{job.note}</small>}{task.ready&&job.assetId&&<button className="primary" onClick={()=>continueEditing(job.assetId!)}>用结果继续编辑</button>}{task.download&&<button disabled={busy} onClick={()=>void resume()}>重新下载结果</button>}{task.pending&&job.paused&&<button disabled={busy} onClick={()=>void resume()}>继续查询</button>}{task.unknown&&<small>请先核对服务记录，当前请求不会自动重发。</small>}</section>}
  <small className="muted">选区外也可能变化</small>
  {unavailable&&<div className="stack"><small role="status">{unavailable}</small><button onClick={()=>window.dispatchEvent(new CustomEvent('paperboat-model-settings',{detail:'imageEdit'}))}>前往设置</button></div>}{error&&<p role="alert">{error}</p>}
  {quote&&<Modal title={`确认局部修图 · ${quote.mode}`} close={()=>setQuote(undefined)}><p>{quote.label} · {quote.params.aspect} · {quote.params.resolution}</p><p>原图与圈选指示图 · {quote.credits===null?'费用待核对':`${quote.priceSource==='historical'?'历史参考':'预计'} ${quote.credits.toLocaleString()} ${real?'':'模拟'}积分`}</p><img className="local-edit-mark" src={`/local/${quote.params.references[1]}`} alt="本次生成使用的圈选区域"/><pre>{quote.params.prompt}</pre><button className="primary" disabled={busy} onClick={()=>void submit()}>确认提交</button></Modal>}
 </div>;
}
