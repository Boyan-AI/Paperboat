import {dialog,nativeImage} from 'electron';
import {mkdir,readFile,rename,writeFile,stat,copyFile,open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {mediaName,type Asset,type Job} from '../shared/media';
import type {Store} from './store';
import {route,id,empty} from './route';
import {AppError} from './errors';

const maxImage=24*1024*1024;
const kinds={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','video/mp4':'mp4'} as const;
type Mime=keyof typeof kinds;

/** 仅识别允许的文件内容，不依赖文件扩展名。 */
function mime(data:Buffer):Mime|undefined{
 if(data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(data[0]===255&&data[1]===216&&data[2]===255)return 'image/jpeg';
 if(data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP')return 'image/webp';
 if(data.toString('ascii',4,8)==='ftyp')return 'video/mp4';
}

/** Electron nativeImage 不解码 WebP；预检 RIFF 及图像帧头，Chromium 负责显示。 */
function webpSize(data:Buffer){
 if(data.length<25||data.readUInt32LE(4)!==data.length-8)return;
 const type=data.toString('ascii',12,16),length=data.readUInt32LE(16);
 if(length>data.length-20)return;
 if(type==='VP8X'&&length===10)return {width:1+data.readUIntLE(24,3),height:1+data.readUIntLE(27,3)};
 if(type==='VP8L'&&length>=5&&data[20]===0x2f){const bits=data.readUInt32LE(21);return {width:1+(bits&0x3fff),height:1+((bits>>>14)&0x3fff)};}
 if(type==='VP8 '&&length>=10&&data.readUIntBE(23,3)===0x9d012a)return {width:data.readUInt16LE(26)&0x3fff,height:data.readUInt16LE(28)&0x3fff};
}

/** 只通过受控资产 ID 访问用户本地文件。 */
export function assets(db:Store,root:string,allowMock=false){
 /** 兼容旧记录资产ID与任务ID不同的关联，不改写历史文件。 */
 const relatedJob=(assetId:string)=>db.get<Job>('jobs',assetId)?.value??db.list<Job>('jobs').find(x=>x.value.assetId===assetId)?.value;
 /** 获取可见的本机媒体，不接受外部路径或旧模拟资产。 */
 const get=(id:string)=>{const a=db.get<Asset>('assets',id)?.value;if(!a||(a.origin==='Mock'&&!allowMock))return;const job=relatedJob(id);return job&&a.kind==='image'?{...a,name:mediaName(job.quote.params.prompt,a.name)}:a;};
 /** 复制文件到本机工作区后写入索引，使用相同 ID 安全重放下载。 */
 async function save(data:Buffer,name:string,origin:Asset['origin'],assetId:string=crypto.randomUUID(),sourceId?:string){
  const existing=get(assetId);if(existing)return existing;
  const type=mime(data);if(!type||data.length===0||data.length>(type==='video/mp4'?128*1024*1024:maxImage)||(type==='video/mp4'&&origin!=='Mock'&&origin!=='Grsai'))throw new AppError('INVALID_FILE','文件格式或大小不受支持');
  const kind=type==='video/mp4'?'video':'image';let dimensions:{width:number;height:number}|undefined;
  if(kind==='image'){
    dimensions=type==='image/webp'?webpSize(data):nativeImage.createFromBuffer(data).getSize();
    if(!dimensions||!dimensions.width||!dimensions.height||dimensions.width*dimensions.height>32_000_000)throw new AppError('INVALID_FILE','图片无效或超过 3200 万像素');
  }
  const folder=join(root,'media',assetId),internal=join('media',assetId,`original.${kinds[type]}`);await mkdir(folder,{recursive:true,mode:0o700});
  const staged=join(folder,`${crypto.randomUUID()}.tmp`);await writeFile(staged,data,{flag:'wx',mode:0o600});
  await rename(staged,join(root,internal));
  const asset:Asset={id:assetId,kind,origin,name,mime:type,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),created:new Date().toISOString(),sourceId,internal,...dimensions};
  db.insert('assets',assetId,asset);return asset;
 }
 /** 按 Web 标准返回单区间，支持桌面视频拖动进度。 */
 async function media(idString:string,request:Request){
  const asset=id.safeParse(idString).success?get(idString):undefined;if(!asset)return new Response(null,{status:404});
  const path=join(root,asset.internal);const info=await stat(path).catch(()=>undefined);
  if(!info?.isFile()||info.size!==asset.bytes)return new Response(null,{status:404});
  const headers=new Headers({'Content-Type':asset.mime,'Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff'});
  const range=request.headers.get('range');let start=0,end=info.size-1;
  if(range){const m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||(!m[1]&&!m[2]))return new Response(null,{status:416,headers:{'Content-Range':`bytes */${info.size}`}});
   if(m[1]){start=Number(m[1]);end=m[2]?Math.min(end,Number(m[2])):end;}else start=Math.max(0,info.size-Number(m[2]));
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=info.size)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${info.size}`}});
   headers.set('Content-Range',`bytes ${start}-${end}/${info.size}`);
  }
  headers.set('Content-Length',String(end-start+1));
  const stream=request.method==='HEAD'?null:Readable.toWeb(createReadStream(path,{start,end})) as ReadableStream<Uint8Array<ArrayBuffer>>;
  return new Response(stream,{headers,status:range?206:200});
 }
 /** 剔除磁盘内部路径后再跨进程传递。 */
 const safe=({internal:_path,...item}:Asset)=>{const job=relatedJob(item.id);return job&&item.kind==='image'?{...item,name:mediaName(job.quote.params.prompt,item.name)}:item;};
 /** 从受控资产读取参考图；不把路径或原始字节暴露给渲染层。 */
 async function reference(id:string){const a=get(id);if(a?.kind!=='image'||a.bytes>8*1024*1024)throw new AppError('INVALID_REF','真实生成的每张参考图不得超过 8 MB');const data=await readFile(join(root,a.internal));if(data.length!==a.bytes||createHash('sha256').update(data).digest('hex')!==a.sha256)throw new AppError('INVALID_REF','参考图已变化，请重新导入');return `data:${a.mime};base64,${data.toString('base64')}`;}
 return {get,save,media,reference,handlers:{
  'assets.list':route(empty,()=>db.list<Asset>('assets').filter(x=>x.value.origin!=='mark'&&!db.get('media-record-hidden',x.value.id)&&(allowMock||x.value.origin!=='Mock')).map(x=>safe(x.value))),
  /** 图像与短片共用隐藏记录入口，保留素材引用、任务查询和费用账本。 */
  'records.remove':route(z.strictObject({id}),({id})=>{const job=db.get<Job>('jobs',id)?.value,asset=get(id);if((!job||(!allowMock&&job.origin==='Mock'))&&!asset)throw new AppError('NOT_FOUND','找不到这条生成记录');db.tx(()=>{const at=new Date().toISOString();db.put('media-record-hidden',id,{at});if(job?.assetId)db.put('media-record-hidden',job.assetId,{at});});}),
  'assets.pick':route(empty,async()=>{
   const picked=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'图片',extensions:['png','jpg','jpeg','webp']}]});if(picked.canceled||!picked.filePaths[0])return null;
   const path=picked.filePaths[0],file=await open(path,'r');
   try{const info=await file.stat();if(!info.isFile()||info.size>maxImage)throw new AppError('INVALID_FILE','仅支持 24 MB 以内的图片');const data=Buffer.alloc(info.size);const {bytesRead}=await file.read(data,0,data.length,0);if(bytesRead!==info.size)throw new AppError('INVALID_FILE','图片文件在读取期间变化');return safe(await save(data,basename(path),'local'));}finally{await file.close();}
  }),
  // 圈图只作为原图的配套参考，不进入画廊。
  'assets.mark':route(z.strictObject({sourceId:id,png:z.instanceof(Uint8Array).refine(v=>v.byteLength<=8*1024*1024)}),async({sourceId,png})=>{
   const source=get(sourceId);if(source?.kind!=='image'||source.origin==='mark'||source.bytes>8*1024*1024||mime(Buffer.from(png))!=='image/png')throw new AppError('INVALID_FILE','圈选需要 8 MB 以内的原图和有效标注');
   return safe(await save(Buffer.from(png),'圈选指示图','mark',undefined,sourceId));
  }),
  /** 本地调整另存为新资产，原图始终保留。 */
  'assets.edited':route(z.strictObject({sourceId:id,png:z.instanceof(Uint8Array).refine(v=>v.byteLength<=maxImage)}),async({sourceId,png})=>{const source=get(sourceId);if(source?.kind!=='image'||mime(Buffer.from(png))!=='image/png')throw new AppError('INVALID_FILE','需要有效原图与 PNG 图像');return safe(await save(Buffer.from(png),`${source.name} · 调整`,'edit',undefined,sourceId));}),
  'assets.export':route(z.strictObject({id}),async({id})=>{
   const asset=get(id);if(!asset)throw new AppError('NOT_FOUND','找不到媒体文件');const ext=kinds[asset.mime as Mime];
   const result=await dialog.showSaveDialog({defaultPath:`纸舟-${id.slice(0,8)}.${ext}`,filters:[{name:asset.kind==='image'?'图像':'短片',extensions:[ext]}]});
   if(result.canceled||!result.filePath)return false;
   await copyFile(join(root,asset.internal),result.filePath);return true;
  }),
 }};
}

/** 加载打包自带的明确标记为 Mock 的媒体。 */
export function fixtureMedia(kind:'image'|'video'){return readFile(join(__dirname,'ui','media',kind==='image'?'train.webp':'train-example.mp4'));}
