import {useEffect,useRef,type ReactNode} from 'react';

/** 共用弹窗用右上角图标关闭，保留原生模态焦点和 Esc 行为。 */
export function Modal({title,close,children,className,onEscape}:{onEscape?:()=>void;className?:string;title:string;close:()=>void;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=dialog.current!;const before=document.activeElement as HTMLElement|null;el.showModal();el.querySelector<HTMLElement>('[data-initial-focus]')?.focus();return ()=>{el.close();before?.focus();};},[]);
  return <dialog className={className} ref={dialog} onKeyDown={e=>{if(e.key==='Escape'&&onEscape){e.preventDefault();e.stopPropagation();onEscape();}}} onCancel={e=>{e.preventDefault();(onEscape??close)();}} aria-label={title}>
    <div className="row spread"><h2>{title}</h2><div className="icon-tools"><button type="button" onClick={close} aria-label="关闭" title="关闭"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div></div>
    {children}
  </dialog>;
}
