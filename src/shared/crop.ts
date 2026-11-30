export type CropRect={x:number;y:number;width:number;height:number};
export type CropHandle='n'|'s'|'e'|'w'|'ne'|'nw'|'se'|'sw';
export const fullCrop:CropRect={x:0,y:0,width:1,height:1};
/** 将数值限定在允许范围内。 */
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
/** 平移归一化选区，保持大小且不允许移出原图。 */
export function moveCrop(r:CropRect,dx:number,dy:number):CropRect{return {...r,x:clamp(r.x+dx,0,1-r.width),y:clamp(r.y+dy,0,1-r.height)};}
/** 从边或角缩放；比例使用归一化坐标比例，固定对边或对角锚点。 */
export function resizeCrop(r:CropRect,handle:CropHandle,dx:number,dy:number,ratio?:number):CropRect{
 const left=handle.includes('w'),right=handle.includes('e'),top=handle.includes('n'),bottom=handle.includes('s'),min=.01;
 if(!ratio){const x=left?clamp(r.x+dx,0,r.x+r.width-min):r.x,y=top?clamp(r.y+dy,0,r.y+r.height-min):r.y;return {x,y,width:(right?clamp(r.x+r.width+dx,r.x+min,1):r.x+r.width)-x,height:(bottom?clamp(r.y+r.height+dy,r.y+min,1):r.y+r.height)-y};}
 const ax=left?r.x+r.width:right?r.x:r.x+r.width/2,ay=top?r.y+r.height:bottom?r.y:r.y+r.height/2;
 const maxW=left?ax:right?1-ax:2*Math.min(ax,1-ax),maxH=top?ay:bottom?1-ay:2*Math.min(ay,1-ay);
 const useWidth=(left||right)&&(!(top||bottom)||Math.abs(dx)>=Math.abs(dy)*ratio);
 let w=useWidth?r.width+(left?-dx:dx):(r.height+(top?-dy:dy))*ratio;
 const limit=Math.min(maxW,maxH*ratio);w=clamp(w,Math.min(limit,Math.max(min,min*ratio)),limit);const h=w/ratio;
 return {x:left?ax-w:right?ax:ax-w/2,y:top?ay-h:bottom?ay:ay-h/2,width:w,height:h};
}
/** 在当前选区内居中切换比例，不扩大到原图外。 */
export function fitCrop(r:CropRect,ratio:number):CropRect{const width=Math.min(r.width,r.height*ratio),height=width/ratio;return {x:r.x+(r.width-width)/2,y:r.y+(r.height-height)/2,width,height};}
/** 顺时针旋转时同步旋转选区，保证选中的内容不变。 */
export function rotateCrop(r:CropRect):CropRect{return {x:1-r.y-r.height,y:r.x,width:r.height,height:r.width};}
/** 将左右边界分别取整，输出尺寸和绘制选区使用同一像素边界。 */
export function cropPixels(r:CropRect,width:number,height:number){const x=clamp(Math.round(r.x*width),0,width-1),y=clamp(Math.round(r.y*height),0,height-1);return {x,y,width:Math.max(1,Math.min(width,Math.round((r.x+r.width)*width))-x),height:Math.max(1,Math.min(height,Math.round((r.y+r.height)*height))-y)};}
