import type {Usage} from './media';
/** 按已核实的生成入口统一新旧任务标签，仅展示映射，不改写历史操作值。 */
const taskLabels:Readonly<Record<string,string>>={
 draft:'初稿',初稿:'初稿',expand:'扩写',扩写:'扩写',shots:'生成分镜',生成分镜:'生成分镜',
 提纲:'提纲',改写:'改写',润色:'润色',续写:'续写',摘要:'摘要',
 prompt:'提示词辅助',提示词辅助:'提示词辅助',
 text_to_image:'文生图',文生图:'文生图',image_to_image:'参考图生图',参考图生图:'参考图生图',
 inpaint:'局部修图',局部修图:'局部修图',outpaint:'扩图',扩图:'扩图',text_to_video:'文生视频',文生视频:'文生视频',
 image_to_video:'图生视频',图生视频:'图生视频',first_last_frames:'首尾帧视频',首尾帧视频:'首尾帧视频'
};
/** 未识别的旧值安全回退，筛选、列表、详情与 CSV 使用同一标签。 */
export function taskName(op?:string){return op&&Object.hasOwn(taskLabels,op)?taskLabels[op]:'未知任务';}
/** 极小非零值保留原精度，只有明确零值才补零。 */
export function amount(value:number,unit:string){return unit==='CNY'?'¥'+(value===0?'0.00':String(value)):`${value} ${unit}`;}
/** 明确费用优先；缺失统一占位，保留原因供详情和导出使用，旧估算不作为实付。 */
export function usageCost(row:Usage){
 const value=row.cost??(row.state==='已确认'?row.credits:undefined),unit=row.cost!==undefined?row.costUnit:row.credits!==undefined?'积分':undefined;
 if(value!==undefined&&unit)return {value,unit,label:amount(value,unit),reason:''};
 const reason=row.costMissing??'unknown';
 return {value:undefined,unit:row.costUnit??'',label:'--',reason:reason==='not_provided'?'服务未提供这笔费用。':reason==='pending'?'系统正在查询任务结果，将自动补齐费用':'这条历史记录没有可确认的费用数据。'};
}
/** 统一 24 小时制；完整时间包含年份及本地时区偏移。 */
export function usageTime(at:string,full=false){const d=new Date(at);if(!Number.isFinite(d.getTime()))return at;const pad=(n:number)=>String(n).padStart(2,'0');const short=`${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;const offset=-d.getTimezoneOffset();return full?`${d.getFullYear()}-${short} UTC${offset>=0?'+':'-'}${pad(Math.floor(Math.abs(offset)/60))}:${pad(Math.abs(offset)%60)}`:short;}
/** 筛选在分页之前执行；日期边界采用当地日历。 */
export function filterUsage(entries:Usage[],range:string,service:string,operation:string,start='',end='',now=new Date()){
 const lower=range==='custom'?(start?new Date(start+'T00:00:00').getTime():-Infinity):range==='all'?-Infinity:new Date(now.getFullYear(),now.getMonth(),now.getDate()-Number(range)+1).getTime();
 const upper=range==='custom'&&end?new Date(end+'T23:59:59.999').getTime():Infinity;
 return entries.filter(x=>(!service||x.service===service)&&(!operation||taskName(x.operation)===operation)&&Date.parse(x.at)>=lower&&Date.parse(x.at)<=upper).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
}

/** CSV 保留原始费用、单位、缺失原因和历史积分，空值与零严格区分。 */
export function usageCsvRows(rows:Usage[]){return [['时间','服务','来源','模型','任务','费用','费用单位','费用缺失原因','原始积分','Token','原始状态'],...rows.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).map(r=>{const c=usageCost(r);return [usageTime(r.at,true),r.service,r.source,r.model,taskName(r.operation),c.value,r.costUnit??c.unit,c.reason,r.credits,r.tokens,r.state];})];}
