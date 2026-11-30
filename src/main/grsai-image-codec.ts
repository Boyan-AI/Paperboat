import {z} from 'zod';
import type {Params} from '../shared/media';
import {AppError} from './errors';

const response=z.object({id:z.string().min(1).max(200),status:z.enum(['running','succeeded','failed','violation']).optional(),results:z.array(z.object({url:z.string().max(4000)})).max(8).optional(),progress:z.number().int().min(0).max(100).optional(),usage:z.object({credits:z.number().int().nonnegative().safe()}).optional()});

/** 已查文档但尚未通过真实联调的 Nano Banana 文生图请求编码。 */
export function encodeImage(model:string,params:Params){
 if(params.kind!=='image'||params.mode!=='text_to_image'||params.references.length||!['1K','2K','4K'].includes(params.resolution)||!params.prompt.trim())throw new AppError('UNVERIFIED','当前参数超出待验证的 Grsai 文生图协议');
 return {model,prompt:params.prompt,images:[],aspectRatio:params.aspect,imageSize:params.resolution,replyType:'async'};
}

/** 校验上游 ID 与结果，签名地址只作为主进程内部数据。 */
export function decodeImage(raw:unknown,expectedId?:string){
 const result=response.safeParse(raw);
 if(!result.success||(expectedId&&(result.data.id!==expectedId||!result.data.status)))throw new AppError('BAD_RESPONSE','Grsai 返回了无法关联的任务');
 const value=result.data,url=value.results?.[0]?.url;if(value.status==='succeeded'&&!url)throw new AppError('BAD_RESPONSE','成功响应没有结果可下载');
 return {id:value.id,state:value.status==='succeeded'?'download_pending':value.status==='running'?'running':value.status?'provider_failed':'pending',url,credits:value.usage?.credits,progress:value.progress} as const;
}
