import {estimate,incompatible,type Catalog,type Model,type Params} from '../shared/media';
import {AppError} from './errors';

// 截至 2026-11-23 的官网图片型号。GPT 系列先开放官方示例确认的 1K 方图参数。
const nanoSpecs:Record<string,string[]>={'nano-banana-2.1':['1K','2K','4K'],'nano-banana-pro':['1K','2K','4K'],'nano-banana-2':['1K','2K','4K'],'nano-banana-2-lite':['1K'],'nano-banana-fast':['1K'],'nano-banana-2-cl':['1K'],'nano-banana-pro-cl':['1K'],'nano-banana-2-2k-cl':['2K'],'nano-banana-2-4k-cl':['4K'],'nano-banana-pro-4k-vip':['4K'],'nano-banana-pro-vip':['1K','2K']};
const gptImages=['gpt-image-2.6','gpt-image-2.6-sunburst','gpt-image-2.6-flare','gpt-image-2.5','gpt-image-2.5-sunburst','gpt-image-2.5-flare','gpt-image-2','gpt-image-2-vip'];
const videoModes=['text_to_video','image_to_video','first_last_frames'];

/** 本地协议允许列表；远端目录不能启用新协议、请求目标或参数。 */
export const realCatalog:Catalog={schemaVersion:1,revision:'grsai-local-v2',environment:'production',publishedAt:'2026-11-23T00:00:00Z',expiresAt:'2099-12-31T00:00:00Z',models:[
 ...Object.entries(nanoSpecs).map(([modelId,resolutions]):Model=>({modelId,label:modelId==='nano-banana-2'?'Nano Banana 2':modelId,kind:'image',adapter:'grsai.nano',ready:true,capabilities:{modes:['text_to_image','image_to_image','inpaint','outpaint'],aspects:['1:1','16:9','9:16'],resolutions,maxReferences:2},pricing:null})),
 ...gptImages.map((modelId):Model=>({modelId,label:modelId,kind:'image',adapter:'grsai.gpt-image',ready:true,capabilities:{modes:['text_to_image','image_to_image','inpaint','outpaint'],aspects:['1:1'],resolutions:['1K'],maxReferences:2},pricing:null})),
 {modelId:'wan-3.0',label:'Wan 3.0',kind:'video',adapter:'grsai.wan',ready:true,capabilities:{modes:videoModes,aspects:['16:9','9:16'],resolutions:['480p','720p','1080p'],maxReferences:2,minSeconds:2,maxSeconds:30},pricing:null},
 {modelId:'minimax-h3',label:'MiniMax H3',kind:'video',adapter:'grsai.minimax',ready:true,capabilities:{modes:videoModes,aspects:['16:9','9:16'],resolutions:['480p','768p','1080p'],maxReferences:2,minSeconds:10,maxSeconds:15,maxSecondsByResolution:{'1080p':10}},pricing:null},
 {modelId:'agnes-video-2.5',label:'Agnes Video 2.5',kind:'video',adapter:'grsai.agnes',ready:true,capabilities:{modes:videoModes,aspects:['16:9','9:16','21:9','4:3','1:1','3:4'],resolutions:['720p','1080p','2K'],maxReferences:2,minSeconds:4,maxSeconds:12},pricing:null},
]};

/** 受信配置提供的目录仅覆盖已知协议的报价，不能凭远端字段扩展可执行能力。 */
export function effectiveCatalog(remote:Catalog|undefined,now=Date.now()):Catalog{
 if(!remote||remote.environment!=='production'||Date.parse(remote.expiresAt)<=now)return realCatalog;
 return {...realCatalog,revision:`${realCatalog.revision}:${remote.revision}`,expiresAt:remote.expiresAt,publishedAt:remote.publishedAt,models:realCatalog.models.map(model=>{
  const listed=remote.models.find(m=>m.modelId===model.modelId&&m.kind===model.kind&&m.adapter===model.adapter);
  return listed?{...model,ready:model.ready&&listed.ready,pricing:listed.pricing}:model;
 })};
}

/** 有有效费率时使用目录；否则仅在已实测参数上给历史参考。 */
export function realCredits(model:Model,p:Params,now:number){
 const rated=estimate(model,p,now);
 return rated!==null?{credits:rated,priceSource:'catalog' as const}:{credits:observedCredits(model.modelId,p),priceSource:'historical' as const};
}

/** 只复用可比参数下的历史积分作为参考，不承诺当前价格。 */
export function observedCredits(model:string,p:Params){return model==='nano-banana-2'&&p.mode==='text_to_image'&&p.resolution==='1K'&&p.aspect==='1:1'?1200:null;}

/** 依据各自文档编码异步请求；局部修图使用定位参考图引导，不宣称精确遮罩约束。 */
export function encodeMedia(model:string,p:Params,references:string[]){
 const common={model,prompt:[p.prompt,p.motion].filter(Boolean).join('\n'),aspectRatio:p.aspect,replyType:'async'};
 if(references.length!==p.references.length)throw new AppError('INVALID_REF','参考图数量不匹配');
 const spec=realCatalog.models.find(m=>m.modelId===model);
 if(!spec||spec.kind!==p.kind)throw new AppError('UNVERIFIED','不支持此生产协议');
 const reason=incompatible(spec,p);if(reason)throw new AppError('INVALID_PARAMS',reason);
 if(p.kind==='image'){
  const instruction=p.mode==='outpaint'?'在保留原图主体和细节的前提下扩展画面边缘。':p.mode==='inpaint'?(references.length===2?'第一张是原图，第二张仅作位置标注。第二张的红圈或半透明红色区域仅指示要修改的位置，按用户描述修改这些区域，尽量保持标注区域外的原图内容不变，输出不得保留红圈、红色覆盖或其他标注。':'在尽量保留未指定区域的前提下，按说明编辑参考图。'):'';
  if(p.mode!=='text_to_image'&&!references.length)throw new AppError('INVALID_REF','修图需要参考原图');
  const image={...common,prompt:[instruction,p.prompt].filter(Boolean).join('\n'),images:references};
  return spec.adapter==='grsai.gpt-image'?{...image,aspectRatio:'1024x1024',quality:'auto'}:{...image,imageSize:p.resolution};
 }
 const aspectRatio=spec.adapter==='grsai.minimax'?(p.aspect==='9:16'?'portrait':'landscape'):p.aspect;
 return {...common,aspectRatio,resolution:spec.adapter==='grsai.agnes'&&p.resolution==='2K'?'2k':p.resolution,duration:p.seconds,...(p.mode==='first_last_frames'?{firstFrame:references[0],lastFrame:references[1]}:references.length?{images:references}:{})};
}
