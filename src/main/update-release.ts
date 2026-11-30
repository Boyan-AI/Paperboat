import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {z} from 'zod';

const repository='Boyan-AI/Paperboat';
const version=z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const artifact=z.object({platform:z.literal('darwin'),arch:z.literal('arm64'),name:z.string().regex(/^Zhizhou-[\d.]+-mac-arm64\.dmg$/),size:z.number().int().positive().max(1024**3),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const updateManifest=z.object({schema:z.literal(1),version,artifacts:z.array(artifact).max(8)}).strict();
export type UpdateManifest=z.infer<typeof updateManifest>;
export type UpdateResult={state:'no-release'|'latest'|'available'|'unsupported'|'network-error';version?:string;manifest?:UpdateManifest;url?:string};

/** 按三段数字比较正式版，拒绝不明确的版本与隐式降级。 */
export function newer(candidate:string,current:string){
  const a=version.parse(candidate).split('.').map(Number),b=version.parse(current).split('.').map(Number);
  for(let i=0;i<3;i++){if(a[i]!==b[i])return a[i]>b[i];}return false;
}

/** 下载仅允许 GitHub 固定仓库与明确的资产 CDN，不接受任意 HTTPS 跳转。 */
export function trustedUpdateUrl(input:string){
  const url=new URL(input);
  if(url.protocol!=='https:'||url.username||url.password||url.port)throw new Error('不可信更新地址');
  const api=url.hostname==='api.github.com'&&url.pathname===`/repos/${repository}/releases/latest`;
  const asset=url.hostname==='github.com'&&url.pathname.startsWith(`/${repository}/releases/download/`);
  const cdn=['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname);
  if(!api&&!asset&&!cdn)throw new Error('不可信更新地址');
  return url.href;
}

/** 每一跳都重新验证地址；同一请求的全部跳转共用截止时间。 */
export async function updateResponse(input:string,fetcher:typeof fetch=fetch,timeout=30_000){
  let url=trustedUpdateUrl(input);
  const signal=AbortSignal.timeout(timeout);
  for(let i=0;i<5;i++){
    const response=await fetcher(url,{redirect:'manual',signal,headers:{Accept:'application/vnd.github+json','User-Agent':'Paperboat-Updater'}});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');await response.body?.cancel();
      if(!location)throw new Error('更新跳转缺少地址');url=trustedUpdateUrl(new URL(location,url).href);continue;
    }
    return response;
  }
  throw new Error('更新跳转过多');
}

/** 限制元数据流实际大小，避免服务器绕过 Content-Length 耗尽内存。 */
async function boundedJson(response:Response){
  if(!response.ok||!response.body)throw new Error('更新元数据请求失败');
  const chunks:Uint8Array[]=[];let size=0;
  const reader=response.body.getReader();
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1024*1024)throw new Error('更新元数据过大');chunks.push(value);}}
  finally{await reader.cancel();reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** 无凭据读取公开正式发行版，并将版本、平台和资产大小绑定到同一份清单。 */
export async function checkRelease(current:string,platform=process.platform,arch=process.arch,fetcher:typeof fetch=fetch):Promise<UpdateResult>{
  if(platform!=='darwin'||arch!=='arm64')return {state:'unsupported'};
  try{
    const response=await updateResponse(`https://api.github.com/repos/${repository}/releases/latest`,fetcher);
    if(response.status===404){await response.body?.cancel();return {state:'no-release'};}
    const release=z.object({tag_name:z.string(),draft:z.literal(false),prerelease:z.literal(false),assets:z.array(z.object({name:z.string(),size:z.number().int().positive(),browser_download_url:z.string(),digest:z.string().nullable().optional()}))}).parse(await boundedJson(response));
    const next=version.parse(release.tag_name.replace(/^v/,''));
    if(!newer(next,current))return {state:'latest',version:current};
    const manifests=release.assets.filter(a=>a.name==='paperboat-update.json');
    if(manifests.length!==1)throw new Error('更新清单缺失或重复');
    const base=`https://github.com/${repository}/releases/download/${release.tag_name}/`;
    if(manifests[0].browser_download_url!==base+'paperboat-update.json')throw new Error('更新清单来源不符');
    const manifest=updateManifest.parse(await boundedJson(await updateResponse(manifests[0].browser_download_url,fetcher)));
    if(manifest.version!==next)throw new Error('更新版本不符');
    const packages=manifest.artifacts.filter(a=>a.platform===platform&&a.arch===arch);
    if(packages.length===0)return {state:'unsupported',version:next};
    if(packages.length!==1)throw new Error('更新包重复');
    const pack=packages[0],assets=release.assets.filter(a=>a.name===pack.name);
    if(pack.name!==`Zhizhou-${next}-mac-arm64.dmg`||assets.length!==1||assets[0].size!==pack.size||assets[0].browser_download_url!==base+pack.name)throw new Error('更新包信息不符');
    if(assets[0].digest&&assets[0].digest!==`sha256:${pack.sha256}`)throw new Error('发行哈希不符');
    return {state:'available',version:next,manifest,url:assets[0].browser_download_url};
  }catch{return {state:'network-error'};}
}

/** 仅创建新下载文件，流式校验字节数和 SHA-256；失败文件由调用方隔离，绝不安装。 */
export async function downloadRelease(result:UpdateResult,path:string,fetcher:typeof fetch=fetch){
  if(result.state!=='available'||!result.manifest||!result.url)throw new Error('没有可下载更新');
  const manifest=updateManifest.parse(result.manifest),pack=manifest.artifacts[0];
  if(manifest.version!==result.version||manifest.artifacts.length!==1)throw new Error('更新清单不符');
  const response=await updateResponse(result.url,fetcher,10*60_000);
  if(!response.ok||!response.body)throw new Error('下载失败');
  const length=response.headers.get('content-length');
  if(length!==null&&Number(length)!==pack.size){await response.body.cancel();throw new Error('下载大小不符');}
  const file=await open(path,'wx',0o600),hash=createHash('sha256'),reader=response.body.getReader();let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>pack.size)throw new Error('下载大小超限');hash.update(value);await file.writeFile(value);}
    if(size!==pack.size||hash.digest('hex')!==pack.sha256)throw new Error('更新包校验失败');
    await file.sync();
  }finally{await reader.cancel();reader.releaseLock();await file.close();}
  return path;
}
