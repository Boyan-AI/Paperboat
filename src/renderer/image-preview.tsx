import {useState,useRef,useId} from 'react';
import {Modal} from './modal';
import {call,message} from './api';
import type {LocalAsset} from './media';
/** 方竖图左图右栏，宽横图上图下操作；详情开合均保持操作区和外框稳定。 */
export function ImagePreview({asset,description,provider,close,edit,reference,video}:{asset:LocalAsset;description:string;provider:string;close:()=>void;edit:()=>void;reference:()=>Promise<void>;video:()=>Promise<void>}){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false),[detailsOpen,setDetailsOpen]=useState(false);const detailsTrigger=useRef<HTMLButtonElement>(null),detailsId=useId();
 const [wide,setWide]=useState(()=>!!asset.width&&!!asset.height&&asset.width/asset.height>=1.5);
 /** Esc先收起右栏详情并还焦点，再次按下关闭整个预览。 */
 function escape(){if(detailsOpen){setDetailsOpen(false);requestAnimationFrame(()=>detailsTrigger.current?.focus());}else close();}
 /** 执行当前图片操作，失败留在弹窗内给出具体原因。 */
 async function perform(action:()=>Promise<unknown>){if(busy)return;setError('');setBusy(true);try{await action();}catch(e){setError(message(e));}finally{setBusy(false);}}
 const actions=<div className="preview-footer-actions"><button className="primary" disabled={busy} onClick={()=>void perform(()=>call('assets.export',{id:asset.id}))}>保存图片</button><button disabled={busy} onClick={edit}>去 P 图</button><button disabled={busy} onClick={()=>void perform(reference)}>用作参考图</button><button disabled={busy} onClick={()=>void perform(video)}>用作短片参考</button></div>;
 const trigger=<button className="preview-details-trigger" ref={detailsTrigger} aria-expanded={detailsOpen} aria-controls={detailsId} onClick={()=>setDetailsOpen(value=>!value)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={detailsOpen?'m7 14 5-5 5 5':'m7 10 5 5 5-5'}/></svg>{wide&&detailsOpen?'返回图片':'生成详情'}</button>;
 const details=detailsOpen&&<section className="preview-details-view" id={detailsId} aria-label="生成详情" tabIndex={0}><div className="preview-detail-actions"><small>服务商：{provider}</small><button disabled={!description||busy} onClick={()=>void perform(async()=>{await call('clipboard.write',{text:description});setCopied(true);})}>{copied?'已复制':'复制描述'}</button></div><pre className="preview-description">{description||'无生成描述'}</pre></section>;
 return <Modal title="图片预览" className={`image-preview-modal${wide?' preview-wide':''}`} close={close} onEscape={escape}>
  <div className="preview-body">
   <div className="preview-image-stage"><img className="result-preview" style={{visibility:wide&&detailsOpen?'hidden':'visible'}} aria-hidden={wide&&detailsOpen} onLoad={e=>{const image=e.currentTarget;setWide(image.naturalWidth/image.naturalHeight>=1.5);}} src={`/local/${asset.id}`} alt="预览图片"/>{wide&&details}</div>
   {wide?<div className="preview-sidebar preview-wide-footer" aria-label="图片操作"><div className="preview-wide-tools">{trigger}{actions}</div>{error&&<p className="field-error" role="alert">{error}</p>}</div>:<aside className="preview-sidebar" aria-label="图片操作与详情">{actions}{trigger}<div className="preview-detail-slot">{error&&<p className="field-error" role="alert">{error}</p>}{details}</div></aside>}
  </div>
 </Modal>;
}
