import {useRef,type PointerEvent} from 'react';
import {moveCrop,resizeCrop,type CropRect,type CropHandle} from '../shared/crop';
/** 在已旋转图像的归一化坐标中移动、拉伸裁剪框，窗口缩放不改变选区。 */
export function ImageCrop({rect,change,ratio,width,height}:{rect:CropRect;change:(r:CropRect)=>void;ratio?:number;width:number;height:number}){
 const drag=useRef<{x:number;y:number;rect:CropRect;handle:CropHandle|'move';pointer:number}|undefined>(undefined);
 /** 通过真实显示边界归一化指针坐标，捕获拖动以支持拖出图像后继续调整。 */
 function down(e:PointerEvent<HTMLDivElement>){if(e.button!==0)return;const handle=(e.target as HTMLElement).closest<HTMLElement>('[data-crop-handle]')?.dataset.cropHandle as CropHandle|'move'|undefined;if(!handle)return;e.preventDefault();e.currentTarget.focus();const b=e.currentTarget.getBoundingClientRect();drag.current={x:(e.clientX-b.x)/b.width,y:(e.clientY-b.y)/b.height,rect,handle,pointer:e.pointerId};if(e.isTrusted)e.currentTarget.setPointerCapture(e.pointerId);}
 /** 使用按下时的选区计算每一帧，避免累计误差；取消手势恢复起点。 */
 function move(e:PointerEvent<HTMLDivElement>){const d=drag.current;if(!d||d.pointer!==e.pointerId)return;const b=e.currentTarget.getBoundingClientRect(),dx=(e.clientX-b.x)/b.width-d.x,dy=(e.clientY-b.y)/b.height-d.y;change(d.handle==='move'?moveCrop(d.rect,dx,dy):resizeCrop(d.rect,d.handle,dx,dy,ratio));}
 return <div className="crop-overlay" tabIndex={0} role="group" aria-label="裁剪选区，拖动边角调整，方向键移动" onPointerDown={down} onPointerMove={move} onPointerUp={e=>{move(e);drag.current=undefined;}} onPointerCancel={()=>{if(drag.current)change(drag.current.rect);drag.current=undefined;}} onLostPointerCapture={()=>{drag.current=undefined;}} onKeyDown={e=>{const step=e.shiftKey?10:1;if(e.key==='Escape'){e.preventDefault();if(drag.current){change(drag.current.rect);drag.current=undefined;}else e.currentTarget.blur();}else if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();change(moveCrop(rect,(e.key==='ArrowRight'?step:e.key==='ArrowLeft'?-step:0)/width,(e.key==='ArrowDown'?step:e.key==='ArrowUp'?-step:0)/height));}}}>
  <svg className="crop-shade" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path fillRule="evenodd" d={`M0 0H100V100H0Z M${rect.x*100} ${rect.y*100}v${rect.height*100}h${rect.width*100}v${-rect.height*100}Z`}/></svg>
  <div className="crop-selection" data-crop-handle="move" style={{left:`${rect.x*100}%`,top:`${rect.y*100}%`,width:`${rect.width*100}%`,height:`${rect.height*100}%`}}><div className="crop-thirds" aria-hidden="true"/>{(['nw','n','ne','e','se','s','sw','w'] as const).map(handle=><span key={handle} className={`crop-handle crop-${handle}`} data-crop-handle={handle} aria-hidden="true"/>)}</div>
 </div>;
}
