import type {Job} from './media';
/** 仅在模型声明的比例与原图近似一致时沿用，容忍导出尺寸取整误差。 */
export function originalAspect(width:number,height:number,aspects:string[]){if(width<=0||height<=0)return '';return aspects.find(value=>{const [w,h]=value.split(':').map(Number);return w>0&&h>0&&Math.abs(w/h-width/height)/(width/height)<.015;})??'';}
/** 由同一任务状态驱动右栏与记录，未知提交不允许自动重新生成。 */
export function localTaskState(job?:Job){
 const state=job?.state;
 return {pending:!!state&&['submitted','pending','running','download_pending'].includes(state),ready:state==='ready',failed:!!state&&['provider_failed','expired','provider_cancelled'].includes(state),download:state==='download_failed',unknown:state==='submission_unknown',label:state?({submitted:'提交中',pending:'排队中',running:'生成中',download_pending:'正在保存结果',ready:'修改完成',provider_failed:'生成失败',expired:'结果已过期',provider_cancelled:'任务已取消',download_failed:'结果下载失败',submission_unknown:'提交状态待确认'} as const)[state]:''};
}
