import {z} from 'zod';

// 媒体草稿独立于文稿历史。
export const mediaKind=z.enum(['image','video']);
export const paramsSchema=z.strictObject({kind:mediaKind,mode:z.enum(['text_to_image','image_to_image','inpaint','outpaint','text_to_video','image_to_video','first_last_frames']),resolution:z.string().min(1).max(25),aspect:z.string().min(1).max(25),seconds:z.number().int().min(1).max(120),references:z.array(z.uuid()).max(8),prompt:z.string().max(8000),motion:z.string().max(2000)});
export type Params=z.infer<typeof paramsSchema>;
export type Draft={id:string;params:Params};
export type Model={modelId:string;label:string;kind:Params['kind'];adapter:string;ready:boolean;notes?:string;capabilities:{modes:string[];resolutions:string[];aspects:string[];maxReferences:number;minSeconds?:number;maxSeconds?:number;maxSecondsByResolution?:Record<string,number>};pricing:null|{basis:'per_request'|'per_output'|'per_second';unit:'credits';ratesByResolution:Record<string,number>;validUntil:string;referenceVideoSecondsBilled?:boolean}};
export type Catalog={schemaVersion:1;revision:string;environment:'fixture'|'production';publishedAt:string;expiresAt:string;models:Model[]};
export type Quote={id:string;draftId:string;mode:'Mock'|'Grsai';revision:string;modelId:string;label:string;credits:number|null;expires:number;params:Params;hash:string;priceSource?:'catalog'|'historical';profileId?:string;node?:'global'|'cn'};
export type Asset={id:string;kind:'image'|'video';origin:'local'|'edit'|'mark'|'Mock'|'Grsai';name:string;mime:string;bytes:number;sha256:string;created:string;sourceId?:string;internal:string;width?:number;height?:number};
export type JobState='submitted'|'pending'|'running'|'download_pending'|'ready'|'submission_unknown'|'provider_failed'|'expired'|'provider_cancelled'|'download_failed';
export type Job={id:string;quote:Quote;at:string;updated:string;state:JobState;remoteId?:string;assetId?:string;note?:string;paused?:boolean;progress?:number;origin:'Mock'|'Grsai'};
export type Usage={id:string;at:string;service:'Grsai'|'DeepSeek';source:'Mock'|'真实';model:string;state:'估算'|'已确认'|'待核对'|'退款';credits?:number;tokens?:number;inputTokens?:number;outputTokens?:number;profileId?:string;operation?:string;cost?:number;costUnit?:string;costMissing?:'not_provided'|'pending'|'unknown'};

/** 为每个媒体入口构造独立空白参数。 */
export function blankParams(kind:Params['kind']):Params{return {kind,mode:kind==='image'?'text_to_image':'text_to_video',resolution:kind==='image'?'1K':'480p',aspect:kind==='image'?'1:1':'16:9',seconds:5,references:[],prompt:'',motion:''};}

/** 返回当前参数下第一个明确的不兼容原因。 */
export function incompatible(m:Model,p:Params){
 const c=m.capabilities;if(m.kind!==p.kind)return '媒体类型不同';if(!m.ready)return '维护或尚未验证';if(!c.modes.includes(p.mode))return '不支持此输入方式';if(!c.resolutions.includes(p.resolution))return '不支持此清晰度';if(!c.aspects.includes(p.aspect))return '不支持此画幅';
 const needed=p.mode==='first_last_frames'?2:p.mode.startsWith('text_')?0:1;
 if(p.references.length>c.maxReferences||p.references.length<needed||(p.mode.startsWith('text_')&&p.references.length))return '参考图数量不匹配';
 if(p.kind==='video'&&(p.seconds<(c.minSeconds??1)||p.seconds>Math.min(c.maxSecondsByResolution?.[p.resolution]??Infinity,c.maxSeconds??0)))return '超出当前清晰度的时长限制';
 return '';
}

/** 只对仍有效且可确定的费率报价，避免静默猜费。 */
export function estimate(model:Model,params:Params,now:number){const p=model.pricing;if(!p||Date.parse(p.validUntil)<=now||!Object.hasOwn(p.ratesByResolution,params.resolution))return null;const cost=p.ratesByResolution[params.resolution]*(p.basis==='per_second'?params.seconds:1);return Number.isSafeInteger(cost)?cost:null;}

/** 用描述词前40个Unicode字符命名，折叠空白并保留可辨识前缀。 */
export function mediaName(prompt:string,fallback='生成图片'){const value=Array.from(prompt.replace(/\s+/gu,' ').trim());return value.length?value.slice(0,40).join('')+(value.length>40?'…':''):fallback;}
