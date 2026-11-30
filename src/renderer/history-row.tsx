/** 文稿入口与文字菜单各自可聚焦；菜单在列表底部自动向上展开。 */
export function HistoryRow({title,updated,active,open,rename,remove}:{title:string;updated:string;active:boolean;open:()=>void;rename:()=>void;remove:()=>void}){
 return <div className="history-row"><button type="button" className="history-item" aria-current={active?'true':undefined} title={title} onClick={open}><strong>{title}</strong><small>{new Date(updated).toLocaleDateString()}</small></button><details className="writing-more history-actions" onToggle={e=>{
 const details=e.currentTarget,menu=details.querySelector('div');if(!details.open||!menu)return;
 // 先复位，再根据列表可视边界选择展开方向，避免菜单被滚动容器裁切。
 menu.style.top='calc(100% + 4px)';menu.style.bottom='auto';
 requestAnimationFrame(()=>{if(!details.open)return;const bounds=details.closest('.history-list')?.getBoundingClientRect();if(bounds&&menu.getBoundingClientRect().bottom>bounds.bottom-4){menu.style.top='auto';menu.style.bottom='calc(100% + 4px)';}});
 }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}} onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}><summary aria-label={`文稿更多操作：${title}`} title="更多操作"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></summary><div><button type="button" aria-label={`重命名文稿：${title}`} onClick={e=>{e.currentTarget.closest('details')!.open=false;rename();}}>重命名</button><button type="button" aria-label={`删除文稿：${title}`} onClick={e=>{e.currentTarget.closest('details')!.open=false;remove();}}>删除</button></div></details></div>;
}
