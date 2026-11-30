import {Updates} from './updates';
import {useEffect,useRef,useState} from 'react';
import {Landscape,ThemeIcon,themes,type Theme} from './themes';
import {Modal} from './modal';
import {SmokeMode} from './smoke-mode';
import {call,message} from './api';
import {Documents} from './documents';
import {DefaultModels} from './default-models';
import {Media} from './media';
import {UsagePanel} from './usage';
import {HomeServices} from './home-services';
import {homeTime} from './home-format';
import './grsai-settings.css';

export const pages={home:'首页',article:'写作',image:'图像',video:'短片',usage:'用量',settings:'设置'} as const;
export type Page=keyof typeof pages;
type Positions=Partial<Record<Page,string>>;
type Settings=Awaited<ReturnType<typeof call<'settings.get'>>>;
type Recent=Awaited<ReturnType<typeof call<'workspace.recent'>>>;
const tools=['article','image','video'] as const;
const descriptions=['写一篇文章','生成或编辑图片','生成视频'];
const glyphs=['⌂','✎','▧','▷','≡','⚙'];

/** 仅在标题实际省略时提供提示，并随窗口尺寸更新。 */
function RecentWork({work,open}:{work:Recent[number];open:()=>void}){
 const title=useRef<HTMLElement>(null);
 const [clipped,setClipped]=useState(false);
 useEffect(()=>{
  const element=title.current;if(!element)return;
  /** 使用布局宽度识别省略，完整可见的短标题不提示。 */
  const measure=()=>setClipped(element.scrollWidth>element.clientWidth);
  measure();const observer=new ResizeObserver(measure);observer.observe(element);
  return ()=>observer.disconnect();
 },[work.title]);
 return <button className="home-work-row" onClick={open}><strong ref={title} title={clipped?work.title:undefined}>{work.title}</strong><span>{pages[work.kind]}</span><time dateTime={work.updated}>{homeTime(work.updated)}</time></button>;
}

/** 应用框架、首页入口与最后创作位置。 */
export function App(){
 const [page,setPage]=useState<Page>('home'),[ids,setIds]=useState<Positions>({}),[config,setConfig]=useState<Settings>(),[recent,setRecent]=useState<Recent>([]),[error,setError]=useState(''),[handoff,setHandoff]=useState<{reference:string}>();
 const settingsQueue=useRef(Promise.resolve()),activePage=useRef<Page>('home');
 const [recentLoading,setRecentLoading]=useState(true);
 const entries=useRef<HTMLHeadingElement>(null);
 /** 加载 UI 配置，不发送服务请求。 */
 function reload(){void settingsQueue.current.then(()=>call('settings.get',{})).then(setConfig).catch(e=>setError(message(e)));}
 const [allowMock,setAllowMock]=useState(false);
 useEffect(()=>{void call('app.capabilities',{}).then(x=>setAllowMock(x.allowMock)).catch(e=>setError(message(e)));},[]);
 useEffect(()=>{window.scrollTo(0,0);reload();},[page]);
 useEffect(()=>{if(page!=='home')return;let active=true;setRecentLoading(true);void call('workspace.recent',{}).then(value=>{if(active)setRecent(value);}).catch(e=>{if(active)setError(message(e));}).finally(()=>{if(active)setRecentLoading(false);});return ()=>{active=false;};},[page]);
 /** 切换页面，持久化最后创作而不是设置或用量的位置。 */
 function go(p:Page,id=ids[p]??''){
   activePage.current=p;if(p!=='video')setHandoff(undefined);setPage(p);setError('');setIds(prev=>prev[p]===id?prev:{...prev,[p]:id});
   if((tools as readonly string[]).includes(p)){settingsQueue.current=settingsQueue.current.then(()=>call('settings.set',{last:p,lastId:id})).then(()=>undefined).catch(e=>setError(message(e)));}
 }
 const lastDoc=recent[0];
 const [onboardingDone,dismissOnboarding]=useState(false);
 const needsSetup=!!config&&!onboardingDone&&!config.onboarded&&config.profiles.some(p=>!p.configured);
 /** 保存引导反馈，服务凭据在设置页输入，并交主进程处理。 */
 function finishOnboarding(connect=false){
  dismissOnboarding(true);settingsQueue.current=settingsQueue.current.then(()=>call('settings.set',{onboarded:true})).catch(e=>setError(message(e)));
  if(connect)go('settings');
 }
 useEffect(()=>{/** 创作页以事件携带具体设置定位，返回后重读默认模型。 */
 const open=(e:Event)=>{sessionStorage.setItem('model-settings-target',(e as CustomEvent<string>).detail||'text');go('settings');};window.addEventListener('paperboat-model-settings',open);return ()=>window.removeEventListener('paperboat-model-settings',open);},[]);
 const theme=config?.theme??'sky';
 const canContinue=!!lastDoc;
 return <SmokeMode.Provider value={allowMock}><div className={`shell theme-${theme} ${page==='home'?'home-shell':page==='settings'?'settings-shell':''}`}><aside className="rail"><div className="brand"><span aria-hidden="true" className="mark"><svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M4 15l24-8-7 20-6-8-11-4zM15 19L28 7M15 19l-2 8 5-4"/></svg></span>纸舟</div><nav aria-label="工作区">{(Object.keys(pages) as Page[]).map((p,i)=><button key={p} aria-current={page===p?'page':undefined} onClick={()=>go(p)}><ThemeIcon theme={theme} glyph={glyphs[i]}/>{pages[p]}</button>)}</nav></aside><main><header><h1>{page==='home'?'创作工作台':pages[page]}</h1></header>{error&&<p role="alert" className="notice">{error}</p>}
 {page==='home'&&<div className="home-workspace stack"><section className="hero"><img className="hero-art" src="/media/themes/sea.webp" alt=""/><div className="hero-content"><small>{canContinue?'上次创作':'开始创作'}</small><h2 title={lastDoc?.title}>{lastDoc?.title??'让想法开始航行'}</h2>{lastDoc&&<p className="home-last-meta">{pages[lastDoc.kind]} · {homeTime(lastDoc.updated)}</p>}<button className="primary" disabled={recentLoading} onClick={()=>lastDoc?go(lastDoc.kind,lastDoc.id):entries.current?.focus()}>{recentLoading?'正在读取…':canContinue?'继续创作':'开始创作'}　→</button></div></section><section className="stack home-entry-section"><h2 ref={entries} tabIndex={-1}>开始创作</h2><div className="tool-grid">{tools.map((p,i)=><button className="tool" key={p} onClick={()=>go(p)}><ThemeIcon theme={theme} glyph={glyphs[i+1]}/><div><strong>{pages[p]}</strong><small>{descriptions[i]}</small></div></button>)}</div></section><div className="home-bottom"><section className="panel stack home-recent"><h2>最近作品</h2>{recent.length?<div className="home-recent-list">{recent.map(d=><RecentWork key={d.id} work={d} open={()=>go(d.kind,d.id)}/>)}</div>:<p className="muted home-empty">还没有作品</p>}</section><HomeServices openUsage={()=>go('usage')}/></div></div>}
 {page==='article'&&<Documents active={ids.article??''} select={id=>go('article',id)}/>}
 {(page==='image'||page==='video')&&<Media key={page} kind={page} id={ids[page]??''} seed={page==='video'?handoff:undefined} onDraft={id=>{setIds(prev=>prev[page]===id?prev:{...prev,[page]:id});if(activePage.current===page){settingsQueue.current=settingsQueue.current.then(()=>call('settings.set',{last:page,lastId:id})).then(()=>undefined).catch(e=>setError(message(e)));}}} sendImage={id=>{setHandoff({reference:id});go('video');}}/>}
 {page==='usage'&&<UsagePanel/>}
 {page==='settings'&&config&&<SettingsPanel config={config} reload={reload} setTheme={theme=>{setConfig(prior=>prior?{...prior,theme}:prior);settingsQueue.current=settingsQueue.current.then(()=>call('settings.set',{theme})).catch(e=>{setError(message(e));reload();});}}/>}
 {needsSetup&&<Modal title="欢迎使用纸舟" close={()=>finishOnboarding()}><p>连接服务，开启对应的 AI 功能：</p><ul><li><strong>DeepSeek API Key：</strong>写作和描述词辅助。</li><li><strong>Grsai 账户 Token：</strong>图像、短片、圈选修图及账户积分。</li></ul><div className="row"><button className="primary" onClick={()=>finishOnboarding(true)}>去连接服务</button><button onClick={()=>finishOnboarding()}>稍后配置</button></div></Modal>}
 </main></div></SmokeMode.Provider>;
}

/** 设置页复用凭据接口；仅主动配置时展示输入，失败保留输入及已有配置。 */
function SettingsPanel({config,reload,setTheme}:{config:Settings;reload:()=>void;setTheme:(theme:Theme)=>void}){
 const [status,setStatus]=useState(''),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[failure,setFailure]=useState('');
 const deepseek=config.profiles.find(p=>p.provider==='deepseek')!;
 const grsai=config.profiles.find(p=>p.provider==='grsai')!;
 /** 固定官网入口交主进程校验并打开。 */
 function official(destination:'key'|'billing'){void call('providers.official',{provider:'deepseek',destination}).catch(e=>setStatus(message(e)));}
 return <div className="settings-workspace"><section className="settings-section" aria-labelledby="service-connections"><h2 id="service-connections" tabIndex={-1}>服务连接</h2><div className="service-card">
 <div className="service-row"><div className="service-summary"><h3>DeepSeek</h3><p className="service-status"><span className="status-dot" data-connected={deepseek.configured}/>{deepseek.configured?'已配置':'未配置'}{deepseek.mask&&` · 尾号 ${deepseek.mask.slice(-4)}`}{deepseek.sessionOnly&&' · 仅当前会话'}</p></div><div className="service-actions"><button className="text-link" onClick={()=>official('key')}>获取密钥</button>{deepseek.configured&&<button className="text-link" onClick={()=>official('billing')}>充值</button>}<button disabled={busy} onClick={()=>{setEditing(true);setFailure('');}}>{deepseek.configured?'更换密钥':'配置密钥'}</button>{deepseek.configured&&<button className="danger-link" disabled={busy} onClick={async()=>{if(!confirm('移除 DeepSeek 本机密钥？将无法使用 DeepSeek 写作和描述词辅助，创作内容与用量历史会保留。'))return;setBusy(true);try{await call('providers.remove',{provider:'deepseek'});setEditing(false);reload();}catch(e){setStatus(message(e));}finally{setBusy(false);}}}>移除密钥</button>}</div>
 {editing&&<form className="credential-form" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;setBusy(true);setFailure('');try{const result=await call('providers.configure',{provider:'deepseek',node:'global',key:String(new FormData(form).get('key')??'')});form.reset();setEditing(false);setStatus(result.sessionOnly?'系统加密暂不可用，密钥仅保留在本次会话。':'DeepSeek 凭据已加密保存');reload();}catch(e){setFailure(message(e));}finally{setBusy(false);}}}><label>DeepSeek API Key<input autoFocus name="key" type="password" autoComplete="off" spellCheck={false} required minLength={5} maxLength={512} disabled={busy} aria-describedby={failure?'deepseek-error':undefined}/></label><div className="row"><button className="primary" disabled={busy}>{busy?'正在保存…':'保存密钥'}</button><button type="button" disabled={busy} onClick={()=>setEditing(false)}>取消</button></div>{failure&&<small id="deepseek-error" role="alert">{failure}</small>}</form>}
 </div><GrsaiSettings configured={grsai.configured} node={grsai.node} pending={config.grsaiPendingName} reload={reload}/></div>{status&&<p role="status" className="notice">{status}</p>}</section>
 <Updates/><DefaultModels config={config} reload={reload}/><section className="settings-section"><h2>全局主题</h2><p className="muted">切换配色、侧栏图标和工作区背景。</p><div className="settings-themes" role="group" aria-label="全局主题">{(Object.keys(themes) as Theme[]).map(theme=><button key={theme} className="settings-theme" aria-pressed={config.theme===theme} onClick={()=>setTheme(theme)}><span className="theme-preview"><Landscape theme={theme}/>{config.theme===theme&&<span className="theme-check" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 12 4 4 8-8"/></svg></span>}</span><strong>{themes[theme]}</strong></button>)}</div></section></div>;
}

/** 沿用账户 Token 建钥流程，失败保留输入并提示核对远端建钥意图。 */
function GrsaiSettings({configured,node,pending,reload}:{configured:boolean;node:'global'|'cn';pending?:string;reload:()=>void}){
 const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false);
 /** 账号及充值链接沿用主进程白名单。 */
 function official(destination:'token'|'key'|'billing'){void call('providers.official',{provider:'grsai',destination}).catch(e=>setNotice(message(e)));}
 return <div className="service-row"><div className="service-summary"><h3>Grsai</h3><p className="service-status"><span className="status-dot" data-connected={configured}/>{configured?'已连接':'未连接'}{pending&&' · 待核对'}</p></div><div className="service-actions">{configured?<><button className="text-link" onClick={()=>official('billing')}>充值</button><button onClick={()=>official('token')}>查看账号</button><button className="danger-link" disabled={busy} onClick={async()=>{if(!confirm('断开本机 Grsai 连接？将无法使用 Grsai 图像、短片和描述词辅助；远端 Key 不会自动撤销，创作和历史会保留。'))return;setBusy(true);setNotice('');try{await call('providers.grsai.disconnect',{});reload();}catch(e){setNotice(message(e));}finally{setBusy(false);}}}>断开连接</button></>:<><button className="text-link" onClick={()=>official('token')}>获取账户 Token</button>{!editing&&!pending&&<button disabled={busy} onClick={()=>setEditing(true)}>连接 Grsai</button>}</>}</div>
 {!configured&&(editing||pending)&&<form className="credential-form" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget,data=new FormData(form);setBusy(true);setNotice('');try{await call('providers.grsai.connect',{token:String(data.get('token')??''),node:data.get('node')==='cn'?'cn':'global',...(pending?{retryName:pending}:{})});form.reset();setEditing(false);}catch(e){setNotice(message(e));}finally{reload();setBusy(false);}}}>{pending&&<p role="alert">请先在 Grsai 官网核对是否已经创建 {pending}。若已创建，请先在官网撤销它，再重新连接。<button type="button" className="text-link" onClick={()=>official('key')}>核对 API Key</button></p>}<div className="row"><label>Grsai 账户 Token<input autoFocus type="password" name="token" autoComplete="off" required minLength={5} maxLength={512} disabled={busy}/></label><label>节点<select name="node" defaultValue={node} disabled={busy}><option value="global">全球</option><option value="cn">国内直连</option></select></label></div>{pending&&<label className="row"><input type="checkbox" required disabled={busy}/>我已核对官网，可以创建新的 Key</label>}<div className="row"><button className="primary" disabled={busy}>{busy?'正在连接…':pending?'重新连接':'连接 Grsai'}</button><button type="button" disabled={busy} onClick={()=>setEditing(false)}>取消</button></div></form>}{notice&&<small className="service-notice" role="alert">{notice}</small>}</div>;
}
