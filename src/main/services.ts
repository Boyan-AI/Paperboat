import {safeStorage,shell,clipboard,ClipboardItem} from 'electron';
import {z} from 'zod';
import {empty,provider,route} from './route';
import type {Store} from './store';
import {AppError} from './errors';
import {createGrsaiKey} from './providers';

export type Provider=z.infer<typeof provider>;
type CredentialSlot=Provider|'grsai-account';
export type Profile={id:string;node:'global'|'cn';mask:string;encrypted?:string};
// 固定官网入口；账户 Token 与生成 Key 不是同一个页面。
const official={deepseek:{key:'https://platform.deepseek.com/api_keys',billing:'https://platform.deepseek.com/top_up'},grsai:{key:'https://grsai.com/zh/api-keys',token:'https://grsai.com/zh/user-info',billing:'https://grsai.com/zh/dashboard/billing'}};
const activePages=['home','article','image','video','usage','settings'];
const defaults={theme:'sky' as 'sky'|'sea'|'land',last:'home',lastId:'',lastArticleId:'',onboarded:false,defaultModels:{text:'',imageGenerate:'',imageEdit:'',video:''}};

/** 凭据只在主进程解密；系统加密失效时限当前会话。 */
export function services(db:Store,fetcher:typeof fetch=fetch,board:Pick<typeof clipboard,'read'|'readText'|'write'|'writeText'>=clipboard){
  type Binding={state:'pending';name:string}|{state:'connected';account:Profile;generation:Profile;remoteId:string};
  /** 用一条记录原子保存两把凭据，旧版的独立槽位不参与新连接。 */
  const binding=()=>db.get<Binding|null>('profiles','grsai-binding')?.value;
  let connecting=false;
  const volatile=new Map<string,string>();
  const override=new Map<CredentialSlot,Profile>();
  /** 获取凭据引用，不向渲染层序列化密文。 */
  function profile(p:CredentialSlot){
    if(p==='deepseek')return override.get(p)??db.get<Profile|null>('profiles',p)?.value??undefined;
    const current=binding();
    if(current?.state==='connected')return p==='grsai'?current.generation:current.account;
  }
  /** 读取当前凭据供固定上游适配器使用。 */
  async function credential(p:CredentialSlot){
    const value=profile(p);if(!value)return;
    const memory=volatile.get(value.id);if(memory)return {profile:value,key:memory};
    try{if(value.encrypted){const { result:plaintext }=await safeStorage.decryptStringAsync(Buffer.from(value.encrypted,'base64'));return {profile:value,key:plaintext};}}
    catch{throw new AppError('CREDENTIAL_LOCKED','系统凭据不可读，请重新连接服务');}
    throw new AppError('CREDENTIAL_LOCKED','系统凭据不可读，请重新连接服务');
  }
  const secret=z.string().trim().min(5).max(512).regex(/^[\x21-\x7e]+$/);
  /** 禁止把系统明文后端当成加密存储。 */
  async function encrypt(key:string){
    if(process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text')throw new Error();
    return (await safeStorage.encryptStringAsync(key)).toString('base64');
  }
  /** DeepSeek 可在系统加密不可用时仅保留于当前会话。 */
  async function saveDeepSeek(key:string){
    const prev=profile('deepseek');const value:Profile={id:crypto.randomUUID(),node:'global',mask:'••••'+key.slice(-4)};
    try{value.encrypted=await encrypt(key);}catch{volatile.set(value.id,key);}
    db.put('profiles','deepseek',value.encrypted?value:null);
    if(value.encrypted)override.delete('deepseek');else override.set('deepseek',value);
    if(prev)volatile.delete(prev.id);
    return {sessionOnly:!value.encrypted};
  }
  /** 先验证系统加密、持久化建钥意图，再提交一次；异常留下可在官网核查的名称。 */
  async function connectGrsai({token,node,retryName}:{token:string;node:Profile['node'];retryName?:string}){
    if(connecting)throw new AppError('GRSAI_CONNECT_BUSY','正在连接 Grsai，请等待结果');
    const prior=binding();
    if(prior?.state==='connected')throw new AppError('GRSAI_CONNECTED','请先断开现有连接');
    if(retryName!==(prior?.state==='pending'?prior.name:undefined))throw new AppError('GRSAI_CONNECT_CHECK','请先在 Grsai 官网核对上次创建结果');
    connecting=true;
    try{
      let encrypted:string;
      try{encrypted=await encrypt(token);}catch{throw new AppError('GRSAI_STORAGE','系统加密不可用，未向 Grsai 创建 Key');}
      const id=crypto.randomUUID(),name=`Desktop-${id.slice(0,12)}`;
      db.put('profiles','grsai-binding',{state:'pending',name} satisfies Binding);
      try{
        const remote=await createGrsaiKey(fetcher,node,token,name);
        const account:Profile={id:crypto.randomUUID(),node,mask:'',encrypted};
        const generation:Profile={id,node,mask:'',encrypted:await encrypt(remote.key)};
        db.put('profiles','grsai-binding',{state:'connected',account,generation,remoteId:remote.id} satisfies Binding);
      }catch{throw new AppError('GRSAI_CONNECT_UNKNOWN',`未能完成连接。请在 Grsai 官网核对是否已创建 ${name}；纸舟不会自动重试。`);}
    }finally{connecting=false;}
  }
  return {credential,profile,handlers:{
    // 旧版已移除页面只在读取时回退首页，不改写用户的原始设置。
    'settings.get':route(empty,()=>{const current=binding(),settings={...defaults,...db.get<typeof defaults>('settings','ui')?.value};const valid=activePages.includes(settings.last);return { ...settings,last:valid?settings.last:'home',lastId:valid?settings.lastId:'', grsaiPendingName:current?.state==='pending'?current.name:undefined,profiles:(['deepseek','grsai'] as const).map(p=>{const v=profile(p);return {provider:p,configured:!!v,node:v?.node??'global',mask:p==='deepseek'?v?.mask??'':'',sessionOnly:!!v&&!v.encrypted};}) };}),
    'settings.set':route(z.strictObject({theme:z.enum(['sky','sea','land']).optional(),last:z.enum(['home','article','image','video','usage','settings']).optional(),lastId:z.union([z.uuid(),z.literal('')]).optional(),onboarded:z.literal(true).optional(),defaultModels:z.strictObject({text:z.string().max(160),imageGenerate:z.string().max(160),imageEdit:z.string().max(160),video:z.string().max(160)}).optional()}),patch=>{
     // 单独记忆写作位置，进入设置或其他工作台不会覆盖上次文稿。
     const prior={...defaults,...db.get<typeof defaults>('settings','ui')?.value};
     const lastArticleId=patch.last==='article'&&patch.lastId?patch.lastId:prior.lastArticleId||(prior.last==='article'?prior.lastId:'');
     db.put('settings','ui',{...prior,...patch,lastArticleId});
    }),
    'providers.configure':route(z.strictObject({provider:z.literal('deepseek'),node:z.literal('global'),key:secret}),({key})=>saveDeepSeek(key)),
    'providers.remove':route(z.strictObject({provider:z.literal('deepseek')}),()=>{const prev=profile('deepseek');db.put('profiles','deepseek',null);override.delete('deepseek');if(prev)volatile.delete(prev.id);}),
    'providers.grsai.connect':route(z.strictObject({token:secret,node:z.enum(['global','cn']),retryName:z.string().max(40).optional()}),connectGrsai),
    // 仅断开本机连接，不使用账户 Token 操作远端 Key。
    'providers.grsai.disconnect':route(empty,()=>{if(!connecting&&binding()?.state==='connected')db.put('profiles','grsai-binding',null);}),
    'providers.official':route(z.discriminatedUnion('provider',[z.strictObject({provider:z.literal('deepseek'),destination:z.enum(['key','billing'])}),z.strictObject({provider:z.literal('grsai'),destination:z.enum(['key','billing','token'])})]),input=>shell.openExternal(input.provider==='grsai'?official.grsai[input.destination]:official.deepseek[input.destination])),
    // 两种 MIME 必须在同一次写入中提交，纯文本应用仍可粘贴。
    'clipboard.write':route(z.strictObject({text:z.string().max(2_000_000),html:z.string().max(2_000_000).optional()}),({text,html})=>html?board.write([new ClipboardItem({'text/plain':text,'text/html':html})]):board.writeText(text)),
    'clipboard.read':route(empty,async()=>(await board.readText()).slice(0,2_000_000)),
    // 写作页只读取文本格式，忽略剪贴板上的文件、图片及其他数据。
    'clipboard.readRich':route(empty,async()=>{
     const items=await board.read();
     const html=await items.find(item=>item.types.includes('text/html'))?.getType('text/html');
     const plain=await items.find(item=>item.types.includes('text/plain'))?.getType('text/plain');
     return {text:(plain?await plain.text():await board.readText()).slice(0,2_000_000),html:html&&html.size<=2_000_000?await html.text():''};
    }),
  }};
}
