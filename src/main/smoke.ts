import {dialog,clipboard,ClipboardItem,Menu,nativeImage,type BrowserWindow} from 'electron';
import assert from 'node:assert/strict';
import {mkdir,writeFile,mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixtureMedia} from './assets';
import {tmpdir} from 'node:os';
import {openStore} from './store';
import {services} from './services';
import type {Usage,Asset,Job} from '../shared/media';
import {fixtureCatalog} from './catalog';

/** 仅在未打包的桌面烟测中模拟供应商全链路，永不访问网络。 */
export async function grsaiReplay(){
 const nativeClipboard=process.env.PAPERBOAT_SMOKE_CLIPBOARD==='1'&&(await clipboard.read()).length===0;
 let items:Electron.ClipboardItem[]=[];
 // 默认隔离系统剪贴板，但使用同样的 Electron ClipboardItem 与 IPC。
 const board=nativeClipboard?clipboard:{
  async read(){return items;},
  async write(next:Electron.ClipboardItem[]){items=next;},
  async writeText(text:string){items=[new ClipboardItem({'text/plain':text})];},
  async readText(){const item=items.find(x=>x.types.includes('text/plain'));return item?await (await item.getType('text/plain')).text():'';},
 };
 let attempts=0,homeBalanceReads=0,usageBalanceReads=0,writingFailures=0;
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));
  // 首页余额的成功、零值和失败均走离线协议回放，不接触真实账户。
  if(url.origin==='https://api.deepseek.com'&&url.pathname==='/user/balance'){
   const auth=new Headers(init?.headers).get('Authorization');
   assert.ok(['Bearer fixture-home-balance','Bearer fixture-home-zero','Bearer fixture-home-error','Bearer fixture-usage-balance'].includes(auth??''));
   if(auth==='Bearer fixture-usage-balance'){if(++usageBalanceReads>1)return Response.json({message:'fixture unavailable'},{status:503});return Response.json({is_available:true,balance_infos:[{currency:'CNY',total_balance:'11.38'}]});}
   if(auth==='Bearer fixture-home-error'||(auth==='Bearer fixture-home-balance'&&++homeBalanceReads>1))return Response.json({message:'fixture unavailable'},{status:503});
   const zero=auth==='Bearer fixture-home-zero';
   return Response.json({is_available:!zero,balance_infos:[{currency:'CNY',total_balance:zero?'0.00':'12.30',granted_balance:'0.00',topped_up_balance:zero?'0.00':'12.30'},...zero?[]:[{currency:'USD',total_balance:'0.50',granted_balance:'0.00',topped_up_balance:'0.50'}]]});
  }
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/client/common/getModelStatus')return Response.json({code:0,data:{status:true,error:''}});
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/client/openapi/createAPIKey'){
   const body=JSON.parse(String(init?.body));assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');
   assert.match(body.name,/^Desktop-[0-9a-f-]{12}$/);
   assert.deepEqual(body,{token:attempts===0?'fixture-unknown-token':'fixture-grsai-token',type:0,name:body.name,credits:0,expireTime:0});
   attempts++;assert.ok(attempts<=2);
   if(attempts===1)throw new Error('模拟建钥响应丢失');
   return Response.json({code:0,data:{id:'fixture-managed-key',key:'offline-qa-key'}});
  }
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/client/openapi/getCredits'){
   assert.deepEqual(JSON.parse(String(init?.body)),{token:'fixture-grsai-token'});
   assert.equal(new Headers(init?.headers).has('Authorization'),false);
   return Response.json({code:0,data:{credits:1234}});
  }
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/v1/chat/completions'){
   assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer offline-qa-key');
   const body=JSON.parse(String(init?.body));assert.equal(body.stream,false);
   const payload=JSON.parse(body.messages[0].content.split('\n\n').at(-1));
   assert.equal(body.model,'gemini-3.1-pro');
   assert.equal(payload.operation,'初稿');assert.equal(payload.context,'');
   if(payload.requirements==='回放失败重试'&&writingFailures++===0)return Response.json({message:'fixture failure'},{status:503});
   if(payload.requirements==='回放延迟归属')await new Promise(resolve=>setTimeout(resolve,800));
   return Response.json({choices:[{message:{content:'Grsai 的纸舟建议。'},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}});
  }
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/v1/api/generate'&&init?.method==='POST'){
   assert.equal(new Headers(init.headers).get('Authorization'),'Bearer offline-qa-key');
   return Response.json({id:'qa-real-image'});
  }
  if(url.origin==='https://grsaiapi.com'&&url.pathname==='/v1/api/result'&&url.searchParams.get('id')==='qa-real-image')return Response.json({id:'qa-real-image',status:'succeeded',usage:{credits:1200},results:[{url:'https://file5.aitohumanize.com/qa.webp'}]});
  if(url.href==='https://file5.aitohumanize.com/qa.webp'&&!new Headers(init?.headers).has('Authorization'))return new Response(new Uint8Array(await fixtureMedia('image')),{headers:{'Content-Type':'image/webp'}});
  throw new Error('意外的媒体测试请求');
 };
 return {fetcher,board,nativeClipboard};
}

/** 驱动真实窗口的导航、原生编辑器、IPC、SQLite 和本地媒体播放。 */
export async function smokeDesktop(win:BrowserWindow,nativeClipboard:boolean){
 if(process.env.PAPERBOAT_QA_UPDATES){
  // 更新专项只使用隔离数据，校验真实桥接、手动检查和宽窄布局。
  await win.webContents.executeJavaScript(`(async()=>{await window.zhizhou.invoke('settings.set',{onboarded:true});document.querySelectorAll('nav button')[5].click();})()`);
  await new Promise(r=>setTimeout(r,500));
  await win.webContents.executeJavaScript(`(()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='检查更新');if(!button)throw Error('缺少检查更新入口');button.click();})()`);
  await new Promise(r=>setTimeout(r,300));
  await win.webContents.executeJavaScript(`if(!document.body.textContent.includes('暂不支持本机平台或架构'))throw Error('隔离检查结果未呈现')`);
  const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!;await mkdir(folder,{recursive:true});
  for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,250));await win.webContents.executeJavaScript(`(()=>{const heading=[...document.querySelectorAll('h2')].find(h=>h.textContent==='软件更新');heading.scrollIntoView({block:'center'});if(document.documentElement.scrollWidth>innerWidth)throw Error('更新页横向溢出');})()`);await writeFile(join(folder,`updates-${width}.png`),(await win.webContents.capturePage()).toPNG());}
  console.log('PAPERBOAT_UPDATES_OK');return;
 }
 if(process.env.PAPERBOAT_QA_VIDEO_LAYOUT){await verifyVideoLayout(win);return;}
 if(process.env.PAPERBOAT_QA_WRITING_FINAL){const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!;await mkdir(folder,{recursive:true});await win.webContents.executeJavaScript(`window.zhizhou.invoke('settings.set',{onboarded:true})`);await verifyWritingLayouts(win,folder);console.log('PAPERBOAT_WRITING_FINAL_OK');return;}
 if(process.env.PAPERBOAT_QA_PREVIEW){await mkdir(process.env.PAPERBOAT_QA_SCREENSHOTS!,{recursive:true});await verifyImagePreview(win);return;}
 if(process.env.PAPERBOAT_QA_REFERENCE_LAYOUT){await mkdir(process.env.PAPERBOAT_QA_SCREENSHOTS!,{recursive:true});await win.webContents.executeJavaScript(`window.zhizhou.invoke('settings.set',{onboarded:true})`);await verifyReferenceLayout(win);return;}
 if(process.env.PAPERBOAT_QA_DEFAULT_MODELS){await verifyDefaultModels(win);return;}
 win.webContents.setBackgroundThrottling(false);
 // 首页微调可独立验收，避免其他工作区正在调整的流程阻断本次范围。
 if(process.env.PAPERBOAT_QA_HOME_ONLY){
  const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!;await mkdir(folder,{recursive:true});
  await win.webContents.executeJavaScript(`(async()=>{const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};await invoke('settings.set',{onboarded:true,theme:'sea'});await invoke('documents.create',{kind:'article',title:'用于验证省略提示的完整长标题'.repeat(6)});await invoke('documents.create',{kind:'article',title:'11'});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,150));document.querySelector('nav button').click();})()`);
  for(const width of [1440,800]){
   win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,400));
   await verifyRecentInteractions(win,folder,width);
   await win.webContents.executeJavaScript(`window.scrollTo(0,0)`);await new Promise(r=>setTimeout(r,350));
   await writeFile(join(folder,width+'-home.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());
  }
  console.log('PAPERBOAT_HOME_ONLY_OK');return;
 }
 const exportRoot=await mkdtemp(join(tmpdir(),'paperboat-image-export-'));
 const originalSaveDialog=dialog.showSaveDialog;
 // 只在隔离验收中替换文件选择结果，实际 PNG 编码与落盘仍走生产 IPC。
 dialog.showSaveDialog=(async()=>({canceled:false,filePath:join(exportRoot,'adjusted.png')})) as typeof dialog.showSaveDialog;
 await verifyRetiredNavigation();
 const run=<T>(js:string)=>win.webContents.executeJavaScript(js) as Promise<T>;
 const state=await run<{title:string;node:string;reply:{ok:boolean};bad:{error:{code:string}}}>(`(async()=>({title:document.querySelector('h1')?.textContent,node:typeof require,reply:await window.zhizhou.invoke('settings.get',{}),bad:await window.zhizhou.invoke('settings.get',{extra:true})}))()`);
 assert.equal(state.title,'创作工作台');assert.equal(state.node,'undefined');assert.equal(state.reply.ok,true);assert.equal(state.bad.error.code,'INVALID_INPUT');
 const shot=process.env.PAPERBOAT_SMOKE_SCREENSHOT;
 if(shot){await win.show();await new Promise(resolve=>setTimeout(resolve,250));await writeFile(shot,(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 try{
 const output=await run<{body:string;copy:string;image:boolean;video:number;usage:number}>(`(async()=>{
   const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(k+': '+r.error.message);return r.data;};
   const wait=async(f)=>{for(let i=0;i<140;i++){const v=await f();if(v)return v;await new Promise(r=>setTimeout(r,50));}throw Error('等待桌面 UI 状态超时: '+document.querySelector('main')?.innerText.slice(0,700));};
   // 弹窗打开时只操作最上层弹窗，避免同名按钮误点到被遮挡的记录列表。
   const button=t=>[...([...document.querySelectorAll('dialog[open]')].at(-1)??document).querySelectorAll('button')].filter(b=>b.checkVisibility()).find(b=>b.textContent.trim()===t||(t==='查看报价'&&['生成图片','生成短片'].includes(b.textContent.trim()))||(t==='生成描述建议'&&b.textContent.trim()==='润色描述')||(t==='填入描述词'&&b.textContent.trim()==='使用建议')||(t==='生成'&&b.textContent.trim()==='生成初稿')||b.getAttribute('aria-label')===t);
   const set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));};
   await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});
   const welcome=await wait(()=>document.querySelector('dialog[open][aria-label="欢迎使用纸舟"]'));
   // 首次打开两家均未连接，状态必须有红色文字，不保留旧说明和按钮。
   await wait(()=>document.querySelectorAll('.home-service-row[data-disconnected="true"]').length===2);
   await wait(()=>document.querySelector('.home-empty')?.textContent==='还没有作品'&&!document.querySelector('.hero button')?.disabled);
   if(document.querySelectorAll('.home-service-row').length!==2||[...document.querySelectorAll('.home-service-error')].some(x=>x.textContent!=='未连接'||getComputedStyle(x).color!=='rgb(166, 50, 50)'))throw Error('首页应只显示两家服务与红色未连接状态');
   if([...document.querySelectorAll('nav button')].map(b=>[...b.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join('').trim()).join('|')!=='首页|写作|图像|短片|用量|设置'||document.querySelector('iframe')||document.querySelectorAll('.tool-grid button').length!==3)throw Error('导航与创作入口应只保留当前六页与三个工具');
   for(const operation of ['draft','expand','shots']){const result=await window.zhizhou.invoke('assistant.request',{operation,source:'旧操作',idea:'',target:100});if(result.ok||result.error.code!=='INVALID_INPUT')throw Error('已移除生成操作仍可使用');}
   const closeIcon=welcome.querySelector('button[aria-label="关闭"]');
   const heading=welcome.querySelector('h2');
   if(!closeIcon?.querySelector('svg')||closeIcon.textContent.trim()||welcome.querySelectorAll('button[aria-label="关闭"]').length!==1||closeIcon.getBoundingClientRect().left<heading.getBoundingClientRect().right||closeIcon.getBoundingClientRect().bottom>welcome.querySelector('p').getBoundingClientRect().top)throw Error('关闭应是弹窗右上角图标');
   button('去连接服务').click();
   await wait(async()=>document.querySelector('h1')?.textContent==='设置'&&(await invoke('settings.get',{})).onboarded);
   button('配置密钥').click();button('连接 Grsai').click();await wait(()=>document.querySelector('input[name="token"]'));
   if(document.querySelectorAll('input[name="key"]').length!==1||document.querySelectorAll('input[name="token"]').length!==1)throw Error('引导应只提供 DeepSeek Key 与 Grsai Token');
   if(!button('获取账户 Token')||document.querySelector('[aria-label="Grsai 模型目录"]'))throw Error('未连接时只提供 Token 入口，不显示模型目录');
   document.querySelectorAll('nav button')[0].click();
   await wait(()=>document.querySelector('.hero button')&&!document.querySelector('.hero button').disabled);
   document.querySelector('.hero button').click();
   if(document.activeElement!==document.querySelector('.home-entry-section h2'))throw Error('empty focus');
   document.querySelectorAll('nav button')[1].click();
   (await wait(()=>button('新建文稿'))).click();
   const nameField=await wait(()=>document.querySelector('dialog[open] input'));
   if(document.activeElement!==nameField)throw Error('新建须聚焦文稿名称');
   button('创建文稿').click();await wait(()=>nameField.getAttribute('aria-invalid')==='true'&&document.querySelector('dialog [role=alert]')?.textContent==='请输入文稿名称');
   set(nameField,'桌面烟测');
   (await wait(()=>{const b=button('创建文稿');return b&&!b.disabled?b:null;})).click();
   const body=await wait(()=>document.querySelector('.writing-source [contenteditable="true"][aria-label="正文"]'));
   if(body.textContent.trim()||document.querySelector('.writing-title [role="status"]'))throw Error('空文稿应可编辑、保存成功不常驻提示');
   const [entry]=await invoke('documents.list',{kind:'article',query:'桌面烟测'});
   const getArticle=()=>invoke('documents.get',{id:entry.id});
   const writingTarget=document.querySelector('.writing-generation input[type="number"]');
   if(writingTarget.value!=='100'||document.querySelector('.writing-result'))throw Error('新稿默认100字且正文独占');
   const requirementField=document.querySelector('.writing-topic textarea');
   if(!requirementField.checkVisibility()||requirementField.placeholder!=='写一段海边民宿的介绍，语气自然'||document.querySelector('.writing-generation select'))throw Error('主题未直显或仍有任务下拉');
   set(requirementField,'保留事实，语气更口语');
   button('生成初稿').click();(await wait(()=>button('确认生成'))).click();
   await wait(()=>button('写入正文')&&!button('写入正文').disabled);
   if((await getArticle()).body)throw Error('结果未确认已改正文');
   if(!document.querySelector('.writing-result .writing-pane-heading .writing-apply-actions'))throw Error('采纳操作未置顶');
   button('写入正文').click();await wait(async()=> (await getArticle()).body.includes('保留事实'));
   await wait(()=>!document.querySelector('.writing-topic')&&document.activeElement?.closest('.writing-source'));
   button('撤销采纳').click();await wait(async()=>!(await getArticle()).body);
   const pasteHtml=(node,html)=>{node.focus();const data=new DataTransfer();data.setData('text/html',html);node.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));};
   const sourceAction=t=>document.querySelector('.writing-source button[aria-label="'+t+'"]');
   await wait(()=>!body.textContent.trim());
   pasteHtml(body,'<h2>纸舟桌面验证</h2><p>这是 <b>富文本</b>。</p><ul><li>第一项</li><li>第二项</li></ul>');
   await wait(()=>body.querySelector('h2'));
   const saved=await wait(async()=>{const d=await getArticle();return d.body.includes('**富文本**')?d.body:null;});
   sourceAction('预览排版').click();await wait(()=>body.getAttribute('aria-readonly')==='true');
   sourceAction('返回编辑').click();await wait(()=>body.getAttribute('contenteditable')==='true');
   button('复制正文').click();
   const rich=await wait(async()=>{const r=await invoke('clipboard.readRich',{});return r.html.includes('<strong>富文本</strong>')?r:null;});const copy=rich.text;
   if(copy.includes('**'))throw Error('复制应提供纯文本');
   const range=document.createRange();range.selectNodeContents(body.querySelector('p'));body.focus();getSelection().removeAllRanges();getSelection().addRange(range);
   await wait(()=>button('润色选段'));
   button('润色选段').click();(await wait(()=>button('确认生成'))).click();
   await wait(()=>button('替换选段')&&!button('替换选段').disabled);
   if((await getArticle()).body!==saved)throw Error('选段结果预览改变原稿');
   button('替换选段').click();(await wait(()=>button('确认替换'))).click();
   await wait(async()=> (await getArticle()).body!==saved);
   if(!(await getArticle()).body.includes('## 纸舟桌面验证')||!(await getArticle()).body.includes('第一项'))throw Error('选段替换影响其他段落');
   button('撤销采纳').click();await wait(async()=> (await getArticle()).body===saved);
   button('改写全文').click();(await wait(()=>button('确认生成'))).click();
   await wait(()=>button('替换全文')&&!button('替换全文').disabled);
   if((await getArticle()).body!==saved)throw Error('改写预览改变原稿');
   button('替换全文').click();(await wait(()=>button('确认替换'))).click();
   await wait(async()=> (await getArticle()).body!==saved);
   button('撤销采纳').click();await wait(async()=> (await getArticle()).body===saved);
   document.querySelectorAll('nav button')[5].click();await wait(()=>document.querySelector('h1')?.textContent==='设置');
   document.querySelectorAll('nav button')[1].click();await wait(()=>document.querySelector('.writing-source .tiptap h2'));
   if(button('展开起稿'))button('展开起稿').click();await wait(()=>document.querySelector('.writing-topic textarea'));
   if(document.querySelector('.writing-topic textarea').value!=='保留事实，语气更口语'||document.querySelector('.writing-generation input').value!=='100')throw Error('设置往返丢失主题或目标');
   document.querySelectorAll('nav button')[2].click();
   set(await wait(()=>document.querySelector('.studio textarea')),'山间小站');
   await wait(()=>button('生成描述建议')&&!button('生成描述建议').disabled);
   button('生成描述建议').click();
   await wait(()=>document.querySelector('dialog[aria-label="描述词预览 · Mock"]'));
   button('填入描述词').click();
   await wait(()=>document.querySelector('.studio textarea')?.value.includes('光线'));
   document.querySelector('.prompt-tools summary')?.click();
   (await wait(()=>{const b=button('查看报价')||button('检查参数与报价');return b&&!b.disabled?b:null;})).click();
   (await wait(()=>button('确认提交'))).click();
   const imageJob=await wait(async()=>{const [j]=await invoke('jobs.list',{kind:'image'});if(j?.state==='download_failed')throw Error('Mock 图像落盘失败');return j?.state==='ready'?j:null;});
   const image=await wait(async()=>{const img=document.querySelector('.record-thumbnail img,.asset img');return img?.complete&&img.naturalWidth>0;});
   document.querySelector('.record-thumbnail,.asset').click();
   await wait(()=>document.querySelector('dialog .result-preview'));
   // 预览现有四操作统一使用“用作参考图”，仍验证回到图生图并保留草稿。
   button('用作参考图').click();
   await wait(()=>!document.querySelector('dialog[open]')&&document.querySelector('[role="tab"][aria-selected="true"]')?.textContent==='图生图'&&document.querySelector('.mini'));
   set(document.querySelector('.studio textarea'),'把海边改成黄昏');
   await wait(async()=> (await invoke('drafts.get',{kind:'image'})).params.prompt==='把海边改成黄昏');
   button('文生图').click();
   await wait(()=>document.querySelector('.studio textarea')?.value.includes('光线'));
   button('图生图').click();
   await wait(()=>document.querySelector('.studio textarea')?.value==='把海边改成黄昏');
   const preserved=(await invoke('drafts.get',{kind:'image'})).params;
   await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'retired-model',video:'fixture-video'}});
   document.querySelectorAll('nav button')[5].click();await wait(()=>document.querySelector('h1')?.textContent==='设置');
   await wait(()=>document.querySelector('#default-imageEdit')?.disabled);
   document.querySelectorAll('nav button')[2].click();
   await wait(()=>document.querySelector('.mini')&&document.querySelector('main')?.textContent.includes('已下线'));
   if(document.querySelector('.studio textarea').value!==preserved.prompt)throw Error('设置往返丢失描述词');
   if(!button('查看报价').disabled)throw Error('下线模型仍可报价');
   document.querySelector('.media-default-model button').click();await wait(()=>document.querySelector('#default-imageEdit')?.disabled);
   // 未连接时不能通过控件选型，此处只回放已保存值；连接后的选择由专项验收覆盖。
   await invoke('settings.set',{defaultModels:{...(await invoke('settings.get',{})).defaultModels,imageEdit:'nano-banana-2'}});
   await wait(async()=> (await invoke('settings.get',{})).defaultModels.imageEdit==='nano-banana-2');
   await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});
   document.querySelectorAll('nav button')[2].click();
   await wait(()=>document.querySelector('.mini')&&document.querySelector('.studio textarea')?.value===preserved.prompt);
   if(JSON.stringify((await invoke('drafts.get',{kind:'image'})).params)!==JSON.stringify(preserved))throw Error('设置往返改变草稿参数');
   (await wait(()=>{const b=button('查看报价');return b&&!b.disabled?b:null;})).click();
   (await wait(()=>button('确认提交'))).click();
   await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.state==='ready'&&j.quote.params.mode==='image_to_image'));
   document.querySelector('.record-thumbnail,.asset').click();
   await wait(()=>button('去 P 图'));
   button('去 P 图').click();
   if((await wait(()=>button('基础调整'))).getAttribute('aria-pressed')!=='true')throw Error('P图未默认基础调整');button('局部修图').click();
   const marker=await wait(()=>{const c=document.querySelector('canvas[aria-label="自由圈选画布"]');return c&&c.width>300?c:null;});
   await wait(()=>document.querySelector('.image-pixel-stage img')?.naturalWidth);
   const rect=marker.getBoundingClientRect();
   const pointer=(type,x,y)=>marker.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,clientX:rect.x+rect.width*x,clientY:rect.y+rect.height*y}));
   pointer('pointerdown',.15,.22);pointer('pointermove',.65,.22);pointer('pointermove',.65,.66);pointer('pointerup',.15,.66);
   await wait(()=>!button('撤销').disabled);
   if(!marker.getContext('2d').getImageData(marker.width*.4,marker.height*.4,1,1).data[3])throw Error('闭合选区未绘制');
   button('撤销').click();
   await wait(()=>button('撤销').disabled);
   if(marker.getContext('2d').getImageData(marker.width*.4,marker.height*.4,1,1).data[3])throw Error('撤销未移除遮罩');
   button('基础调整').click();
   set(await wait(()=>[...document.querySelectorAll('.editor-sidebar input[type="range"]')][0]),'120');
   await wait(()=>document.querySelector('.editor-sidebar output')?.textContent==='120%');
   const assetsBefore=await invoke('assets.list',{});
   button('另存调整结果').click();
   await wait(async()=> (await invoke('assets.list',{})).length===assetsBefore.length+1);
   await wait(()=>document.querySelector('.editor-sidebar [role="status"]')?.textContent.includes('已保存'));
   button('文生图').click();
   document.querySelectorAll('nav button')[3].click();
   set(await wait(()=>document.querySelector('h1')?.textContent==='短片'&&document.querySelector('.studio textarea')),'固定镜头，列车驶过');
   (await wait(()=>{const b=button('查看报价')||button('检查参数与报价');return b&&!b.disabled?b:null;})).click();
   (await wait(()=>button('确认提交'))).click();
   await wait(async()=>{const [j]=await invoke('jobs.list',{kind:'video'});if(j?.state==='download_failed')throw Error('Mock 视频落盘失败');return j?.state==='ready'?j:null;});
   (await wait(()=>document.querySelector('.record-thumbnail,.asset'))).click();
   const video=await wait(()=>{const el=document.querySelector('dialog video');if(el?.error)throw Error('本地视频不可读');return el&&el.readyState>=1&&el.duration;});
   const usage=(await invoke('usage.list',{})).filter(x=>x.source==='Mock').length;
   button('关闭').click();
   await wait(()=>!document.querySelector('dialog[open]'));
   document.querySelectorAll('nav button')[2].click();
   await wait(()=>document.querySelector('h1')?.textContent==='图像');
   (await wait(()=>document.querySelector('.record-thumbnail,.asset'))).click();
   (await wait(()=>button('用作短片参考'))).click();
   await wait(()=>document.querySelector('h1')?.textContent==='短片'&&document.querySelector('.mini'));
   set(document.querySelector('.studio textarea'),'参考图片运动');
   await wait(async()=> (await invoke('drafts.get',{kind:'video'})).params.prompt==='参考图片运动');
   document.querySelectorAll('nav button')[4].click();
   await wait(()=>document.querySelectorAll('table tbody tr').length===3);
   // 切到用量页即查询两个服务，无凭据时用清晰的空态，不显示假余额。
   const refreshBalance=await wait(()=>{const b=button('刷新Grsai 积分');return b&&!b.disabled?b:null;});
   await wait(()=>[...document.querySelectorAll('main [role="status"]')].filter(x=>x.textContent.includes('请先在设置中配置凭据')).length>=1);
   refreshBalance.click();
   await wait(()=>!refreshBalance.disabled&&refreshBalance.closest('section').textContent.includes('积分'));
   // 丢失响应后不能直接重发；核对后从真实设置表单连接，再走账户积分与生成。
   document.querySelectorAll('nav button')[5].click();
   (await wait(()=>button('连接 Grsai'))).click();
   set(await wait(()=>document.querySelector('input[name="token"]')),'fixture-unknown-token');
   button('连接 Grsai').click();
   const pending=await wait(async()=> (await invoke('settings.get',{})).grsaiPendingName);
   await wait(()=>button('重新连接')&&document.querySelector('[role="alert"]')?.textContent.includes(pending));
   const blocked=await window.zhizhou.invoke('providers.grsai.connect',{token:'fixture-grsai-token',node:'global'});
   if(blocked.ok||blocked.error.code!=='GRSAI_CONNECT_CHECK')throw Error('未经核对直接重发');
   // 通过 IPC 核对并发请求只允许一次远端创建；页面随后只显示连接状态。
   const payload={token:'fixture-grsai-token',node:'global',retryName:pending};
   const results=await Promise.all([window.zhizhou.invoke('providers.grsai.connect',payload),window.zhizhou.invoke('providers.grsai.connect',payload)]);
   const codes=results.map(r=>r.ok?'ok':r.error.code);
   if(codes.filter(c=>c==='ok').length!==1||!codes.some(c=>c==='GRSAI_CONNECT_BUSY'||c==='GRSAI_CONNECTED'))throw Error('重复绑定未拦截：'+codes.join(', '));
   document.querySelectorAll('nav button')[4].click();
   await wait(()=>document.querySelector('main')?.innerText.replaceAll(',','').includes('1234 积分'));
   const config=await invoke('settings.get',{});
   if(!config.profiles.some(p=>p.provider==='grsai'&&p.configured&&!p.mask)||/fixture-grsai-token|offline-qa-key|encrypted/.test(JSON.stringify(config)))throw Error('配置暴露凭据或未连接');
   document.querySelectorAll('nav button')[5].click();
   await wait(()=>{const actions=button('查看账号')?.parentElement;return actions&&button('断开连接')?.parentElement===actions&&!document.querySelector('[aria-label="Grsai 模型目录"]');});
   button('配置密钥').click();
   const key=await wait(()=>document.querySelector('input[name="key"]'));
   set(key,'fixture-settings-582c');button('保存密钥').click();
   await wait(()=>button('更换密钥'));
   button('更换密钥').click();const replacement=await wait(()=>document.querySelector('input[name="key"]'));
   set(replacement,'不合法的密钥');button('保存密钥').click();
   await wait(()=>document.querySelector('#deepseek-error'));
   if(replacement.value!=='不合法的密钥'||!(await invoke('settings.get',{})).profiles.find(p=>p.provider==='deepseek').mask.endsWith('582c'))throw Error('失败丢失输入或旧配置');
   const nativeConfirm=window.confirm;window.confirm=()=>false;button('移除密钥').click();
   if(!(await invoke('settings.get',{})).profiles.find(p=>p.provider==='deepseek').configured)throw Error('取消移除仍改变配置');
   button('取消').click();window.confirm=nativeConfirm;
   (await wait(()=>button('大海'))).click();
   await wait(async()=> (await invoke('settings.get',{})).theme==='sea'&&document.querySelector('.shell.theme-sea'));
   (await wait(()=>button('陆地'))).click();
   await wait(async()=> (await invoke('settings.get',{})).theme==='land'&&document.querySelector('.shell.theme-land'));
   await invoke('providers.remove',{provider:'deepseek'});
   document.querySelectorAll('nav button')[0].click();
   await wait(()=>document.querySelector('.theme-land .hero-art'));
   const [latest]=await invoke('workspace.recent',{});
   (await wait(()=>{const b=document.querySelector('.hero button');return b&&!b.disabled?b:null;})).click();
   await wait(()=>document.querySelector('h1')?.textContent===({article:'写作',image:'图像',video:'短片'})[latest.kind]);
   document.querySelectorAll('nav button')[3].click();
   await wait(()=>document.querySelector('h1')?.textContent==='短片'&&document.querySelector('.studio textarea')?.value==='参考图片运动'&&document.querySelector('.mini'));
   (await wait(()=>{const b=button('查看报价')||button('检查参数与报价');return b&&!b.disabled?b:null;})).click();
   const refQuote=await wait(()=>document.querySelector('dialog[open]'));
   if(!refQuote.textContent.includes('参考图 1 张')||!refQuote.textContent.includes('图生视频'))throw Error('图生视频报价未展示实际模式和参考图');
   button('确认提交').click();
   await wait(async()=> (await invoke('jobs.list',{kind:'video'})).some(j=>j.state==='ready'&&j.quote.params.mode==='image_to_video'));
   document.querySelectorAll('nav button')[2].click();
   await wait(()=>document.querySelector('h1')?.textContent==='图像');
   // 新草稿旧入口已隐藏，真实服务回放通过当前文生图页签填写独立描述。
   (await wait(()=>button('文生图'))).click();
   set(await wait(()=>document.querySelector('.studio textarea')),'山间小站');
   const service=await wait(()=>document.querySelector('select:has(option[value="real"])'));
   await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'nano-banana-2',imageEdit:'nano-banana-2',video:'wan-3.0'}});
   Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(service,'real');service.dispatchEvent(new Event('change',{bubbles:true}));
   await wait(()=>document.querySelector('main')?.innerText.includes('预计消耗 --'));
   (await wait(()=>{const b=button('查看报价')||button('检查参数与报价');return b&&!b.disabled?b:null;})).click();
   const liveQuote=await wait(()=>document.querySelector('dialog[open][aria-label$="Grsai"]'));
   if(!liveQuote.textContent.includes('Nano Banana 2'))throw Error('确认未显示生成模型');
   button('确认提交').click();
   await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.origin==='Grsai'&&j.state==='ready'&&j.assetId&&!j.remoteId));
   if(!(await invoke('usage.list',{})).some(x=>x.source==='真实'&&x.credits===1200&&x.state==='已确认'))throw Error('未写入真实方式的积分记录');
   // 从实际历史行删除已打开的文稿，验证编辑器、首页及主进程列表均不再显示。
   document.querySelectorAll('nav button')[1].click();
   await wait(()=>document.querySelector('h1')?.textContent==='写作');
   await invoke('settings.set',{defaultModels:{text:'grsai:gemini-3.1-pro',imageGenerate:'nano-banana-2',imageEdit:'nano-banana-2',video:'wan-3.0'}});
   document.querySelectorAll('nav button')[5].click();await wait(()=>document.querySelector('h1')?.textContent==='设置');document.querySelectorAll('nav button')[1].click();
   await wait(()=>document.querySelector('.writing-title'));
   if(button('展开起稿'))button('展开起稿').click();
   const generate=await wait(()=>{const b=button('生成初稿');return b&&!b.disabled?b:null;});generate.click();
   const confirmation=await wait(()=>document.querySelector('dialog[open][aria-label="确认生成"]'));
   if(!confirmation.textContent.includes('Grsai · gemini-3.1-pro'))throw Error('未使用文本默认模型');
   button('确认生成').click();
   await wait(()=>document.querySelector('.writing-result .tiptap')?.textContent.includes('Grsai 的纸舟建议。'));
   if(!(await getArticle()).body.includes('**富文本**'))throw Error('默认模型生成改变正文');
   // 模型异常仍允许保存主题和正文，设置往返后恢复输入。
   await invoke('settings.set',{defaultModels:{text:'retired-text',imageGenerate:'nano-banana-2',imageEdit:'nano-banana-2',video:'wan-3.0'}});
   document.querySelectorAll('nav button')[5].click();await wait(()=>document.querySelector('h1')?.textContent==='设置');document.querySelectorAll('nav button')[1].click();
   await wait(()=>document.querySelector('.writing-title'));if(button('展开起稿'))button('展开起稿').click();await wait(()=>document.querySelector('.writing-model-notice')?.checkVisibility());
   if(button('展开起稿'))button('展开起稿').click();await wait(()=>document.querySelector('.writing-topic textarea'));
   set(document.querySelector('.writing-topic textarea'),'回放失败重试');
   await wait(async()=> (await getArticle()).idea==='回放失败重试');
   if(!button('生成初稿').disabled)throw Error('异常模型未限制生成');
   document.querySelector('.writing-model-notice button').click();await wait(()=>document.activeElement?.id==='default-text');
   const textSelect=document.querySelector('#default-text');set(textSelect,'grsai:gemini-3.1-pro');textSelect.dispatchEvent(new Event('change',{bubbles:true}));
   await wait(async()=> (await invoke('settings.get',{})).defaultModels.text==='grsai:gemini-3.1-pro');
   document.querySelectorAll('nav button')[1].click();await wait(()=>document.querySelector('.writing-title'));if(button('展开起稿'))button('展开起稿').click();await wait(()=>button('生成初稿')&&!button('生成初稿').disabled);
   if(document.querySelector('.writing-topic textarea').value!=='回放失败重试'||document.querySelector('.writing-generation input').value!=='100'||(await getArticle()).body!==saved)throw Error('模型设置往返丢失输入');
   button('生成初稿').click();(await wait(()=>button('确认生成'))).click();
   await wait(()=>button('重试'));if((await getArticle()).body!==saved)throw Error('失败修改正文');
   button('重试').click();(await wait(()=>button('确认生成'))).click();await wait(()=>document.querySelector('.writing-result .tiptap')?.textContent.includes('Grsai 的纸舟建议'));
   const other=await invoke('documents.create',{kind:'article',title:'请求归属另一稿'});
   document.querySelectorAll('nav button')[5].click();await wait(()=>document.querySelector('h1')?.textContent==='设置');document.querySelectorAll('nav button')[1].click();await wait(()=>document.querySelector('.writing-title'));if(button('展开起稿'))button('展开起稿').click();await wait(()=>document.querySelector('.writing-topic textarea'));
   set(document.querySelector('.writing-topic textarea'),'回放延迟归属');
   await wait(async()=> (await getArticle()).idea==='回放延迟归属');
   button('生成初稿').click();(await wait(()=>button('确认生成'))).click();await wait(()=>document.querySelector('.writing-task-status')?.textContent.includes('正在生成'));
   document.querySelector('.history-item[title="请求归属另一稿"]').click();await wait(()=>document.querySelector('.writing-title h2')?.textContent==='请求归属另一稿');
   await new Promise(resolve=>setTimeout(resolve,1000));
   if(document.querySelector('.writing-result')||(await invoke('documents.get',{id:other.id})).body)throw Error('迟到结果串到另一稿');
   document.querySelector('.history-item[title="桌面烟测"]').click();await wait(()=>document.querySelector('.writing-result .tiptap')?.textContent.includes('Grsai 的纸舟建议'));
   if((await getArticle()).body!==saved)throw Error('迟到结果自动改正文');
   await invoke('documents.remove',{id:other.id});
   console.log('PAPERBOAT_WRITING_WORKFLOW_OK');
   document.querySelector('.history-row:has(.history-item[aria-current]) summary').click();
   button('重命名文稿：桌面烟测').click();
   set(await wait(()=>document.querySelector('dialog input')),'桌面改名');
   button('保存名称').click();
   await wait(async()=> (await invoke('documents.list',{kind:'article',query:'桌面改名'})).length);
   document.querySelector('.history-row:has(.history-item[aria-current]) summary').click();button('删除文稿：桌面改名').click();
   await wait(()=>document.querySelector('dialog[open][aria-label="删除文稿"]'));
   button('取消').click();
   await wait(()=>!document.querySelector('dialog[open]'));
   if(!(await invoke('documents.list',{kind:'article',query:'桌面改名'})).length)throw Error('取消删除不得移除文稿');
   document.querySelector('.history-row:has(.history-item[aria-current]) summary').click();button('删除文稿：桌面改名').click();
   (await wait(()=>button('确认删除'))).click();
   await wait(async()=>!(await invoke('documents.list',{kind:'article',query:'桌面改名'})).length&&!document.querySelector('dialog[open]'));
   document.querySelectorAll('nav button')[0].click();
   await wait(()=>document.querySelector('h1')?.textContent==='创作工作台');
   if((await invoke('documents.recent',{})).some(d=>d.kind==='article'))throw Error('已删除的文稿仍出现在首页');
   return {body:saved,copy,image:!!image&&!!imageJob.assetId,video,usage};
 })()`);
 assert.match(output.body,/## 纸舟桌面验证/);assert.match(output.copy,/富文本/);assert.equal(output.image,true);assert.ok(output.video>0);assert.equal(output.usage,3);
 console.log(nativeClipboard?'PAPERBOAT_NATIVE_RICH_CLIPBOARD_OK':'PAPERBOAT_ISOLATED_RICH_CLIPBOARD_OK');
 await verifyWritingRestoration(win);
 await verifyHomeServices(win);
 await verifyUsageWorkspace(win);
 if(process.env.PAPERBOAT_QA_SCREENSHOTS)await captureImageWorkspace(win,process.env.PAPERBOAT_QA_SCREENSHOTS);
 if(process.env.PAPERBOAT_QA_REFERENCE_LAYOUT)await verifyReferenceLayout(win);
 if(process.env.PAPERBOAT_QA_IMAGE_FINAL&&!process.env.PAPERBOAT_QA_REFERENCE_LAYOUT){await verifyImageFinal(win);if(process.env.PAPERBOAT_QA_IMAGE_POLISH)await verifyImagePolish(win);if(process.env.PAPERBOAT_QA_RECORD_CONTROLS)await verifyRecordControls(win);}
 if(process.env.PAPERBOAT_QA_SCREENSHOTS&&!process.env.PAPERBOAT_QA_IMAGE_FINAL&&!process.env.PAPERBOAT_QA_REFERENCE_LAYOUT){if(process.env.PAPERBOAT_QA_WRITING){await verifyWritingLayouts(win,process.env.PAPERBOAT_QA_SCREENSHOTS);await verifyHistoryMenus(win,process.env.PAPERBOAT_QA_SCREENSHOTS);}else await verifyLayouts(win,process.env.PAPERBOAT_QA_SCREENSHOTS);}
 }finally{dialog.showSaveDialog=originalSaveDialog;await rm(exportRoot,{recursive:true,force:true});if(nativeClipboard&&(await clipboard.readText()).includes('纸舟桌面验证')&&(await clipboard.readText()).includes('第二项'))clipboard.clear();}
}

/** 用隔离数据库验证旧导航只在读取时回退，已移除页面不能再次写入。 */
async function verifyRetiredNavigation(){
 const root=await mkdtemp(join(tmpdir(),'paperboat-navigation-')),db=await openStore(root);
 try{
  const api=services(db).handlers;
  for(const last of ['script','models']){
   const legacy={theme:'sea',last,lastId:crypto.randomUUID(),onboarded:true};db.put('settings','ui',legacy);
   const settings=api['settings.get']({});assert.equal(settings.last,'home');assert.equal(settings.lastId,'');assert.equal(settings.theme,'sea');assert.deepEqual(settings.defaultModels,{text:'',imageGenerate:'',imageEdit:'',video:''});
   assert.deepEqual(db.get('settings','ui')?.value,legacy);
   assert.throws(()=>api['settings.set']({last}),{code:'INVALID_INPUT'});
  }
  assert.throws(()=>api['providers.official']({provider:'grsai',destination:'models'}),{code:'INVALID_INPUT'});
  api['settings.set']({theme:'land'});
  const reopened=await openStore(root);
  try{assert.equal(services(reopened).handlers['settings.get']({}).theme,'land');}finally{reopened.close();}
  console.log('PAPERBOAT_THEME_REOPEN_OK');
  console.log('PAPERBOAT_RETIRED_NAVIGATION_OK');
 }finally{db.close();await rm(root,{recursive:true,force:true});}
}

/** 在隔离账户中验证首页余额、配置变化和缓存回退，并保存实际窗口截图。 */
async function verifyHomeServices(win:BrowserWindow){
 const web=win.webContents,folder=process.env.PAPERBOAT_QA_SCREENSHOTS;
 if(folder)await mkdir(folder,{recursive:true});
 /** 每个用例通过真实导航与 IPC 操作，不替换组件或浏览器桥。 */
 const run=(body:string)=>web.executeJavaScript(`(async()=>{
  const q=s=>document.querySelector(s),nav=i=>document.querySelectorAll('nav button')[i].click();
  const wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(r=>setTimeout(r,30));}throw Error('首页服务状态未就绪: '+document.querySelector('main')?.innerText);};
  const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};
  const deep=()=>q('.home-service-row[data-provider="deepseek"]');
  const ready=()=>deep()?.querySelector('dd[aria-busy="false"]');
  const configure=async key=>{nav(5);await wait(()=>q('h1')?.textContent==='设置');await invoke('providers.configure',{provider:'deepseek',node:'global',key});nav(0);};
  ${body}
 })()`);
 /** 截图前滚动到服务模块，并验证金额在当前宽度下完整显示。 */
 async function capture(name:string){
  await run(`q('.home-services').scrollIntoView({block:'end'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));for(const el of q('.home-services').querySelectorAll('dt,dd')){if(el.scrollWidth>el.clientWidth+1)throw Error('服务名称或余额溢出');}`);
  if(folder)await writeFile(join(folder,name),(await web.capturePage(undefined,{stayAwake:true})).toPNG(),{flag:'wx'});
 }
 await run(`await wait(()=>deep()?.dataset.disconnected==='true'&&q('.home-service-row[data-provider="grsai"] dd')?.textContent==='1,234 积分');`);
 await capture('home-services-partial.png');
 await run(`await configure('fixture-home-balance');await wait(()=>ready()&&deep().textContent.includes('12.30 CNY / 0.50 USD'));if(deep().querySelector('dd small')||deep().dataset.disconnected)throw Error('成功余额不应标记未连接或缓存');`);
 await capture('home-services-connected.png');
 win.setContentSize(1024,768);await capture('home-services-connected-narrow.png');win.setContentSize(1440,900);
 await run(`nav(5);await wait(()=>q('h1')?.textContent==='设置');nav(0);await wait(()=>ready()&&deep().textContent.includes('12.30 CNY / 0.50 USD')&&deep().textContent.includes('（上次）'));`);
 await capture('home-services-cached.png');
 await run(`await configure('fixture-home-zero');await wait(()=>ready()&&deep().querySelector('strong')?.textContent==='0.00 CNY');if(deep().dataset.disconnected)throw Error('零余额仍是已连接账户');`);
 await run(`await configure('fixture-home-error');await wait(()=>ready()&&deep().textContent.includes('余额查询失败'));if(deep().querySelector('strong'))throw Error('更换账户后不得显示旧余额');`);
 await capture('home-services-error.png');
 await run(`nav(5);await wait(()=>q('h1')?.textContent==='设置');await invoke('providers.remove',{provider:'deepseek'});nav(0);await wait(()=>deep()?.dataset.disconnected==='true');if(deep().querySelector('strong'))throw Error('移除凭据后仍显示余额');`);
 await run(`
  if(q('.home-services button').textContent!=='查看用量 →')throw Error('缺少用量入口');
  q('.home-services button').click();await wait(()=>q('h1')?.textContent==='用量');nav(0);await wait(()=>q('.home-workspace'));
  for(const [i,name] of ['写作','图像','短片'].entries()){
   q('.tool-grid').children[i].click();await wait(()=>q('h1')?.textContent===name);
   if(i===1){await wait(()=>q('.image-tabs'));for(const b of q('.image-tabs').children){b.click();await wait(()=>b.getAttribute('aria-selected')==='true');}if(q('.image-tabs').textContent!=='文生图图生图P图')throw Error('图像入口不完整');}
   nav(0);await wait(()=>q('.home-workspace'));
  }
  const title='用于检查首页截断并能查看全名的长标题'.repeat(6);
  const d=await invoke('documents.create',{kind:'article',title});
  nav(5);await wait(()=>q('h1')?.textContent==='设置');nav(0);
  await wait(()=>q('.home-work-row strong')?.title===title);
  if(q('.home-work-row strong').scrollWidth<=q('.home-work-row strong').clientWidth)throw Error('长标题未截断');
  if(q('.hero h2').title!==title)throw Error('横幅未选择最新可恢复作品');
  q('.hero button').click();await wait(()=>q('.writing-title h2')?.title===title);
  nav(0);await wait(()=>q('.home-work-row'));q('.home-work-row').click();await wait(()=>q('.writing-title h2')?.title===title);
  await invoke('documents.remove',{id:d.id});nav(0);await wait(()=>q('.home-workspace'));
  const short=await invoke('documents.create',{kind:'article',title:'1'});
  nav(5);await wait(()=>q('h1')?.textContent==='设置');nav(0);await wait(()=>q('.hero h2')?.textContent==='1');
  if(!q('.home-last-meta').textContent.startsWith('写作 · 今天 '))throw Error('上次创作副信息错误');
  q('.hero button').click();await wait(()=>q('.writing-title h2')?.title==='1');
  if((await invoke('settings.get',{})).lastId!==short.id)throw Error('继续创作记录不匹配');
  await invoke('documents.remove',{id:short.id});nav(0);await wait(()=>q('.home-workspace'));
  if(q('.rail .connect'))throw Error('侧栏不应显示管理服务');nav(5);await wait(()=>q('h1')?.textContent==='设置');nav(0);await wait(()=>q('.home-workspace'));
 `);
 console.log('PAPERBOAT_HOME_NAVIGATION_OK');
 console.log('PAPERBOAT_HOME_SERVICES_OK');
}

/** 隔离验证默认模型候选筛选、失败重试、保存、宽窄布局及不兼容提示。 */
async function verifyDefaultModels(win:BrowserWindow){
 const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!;await mkdir(folder,{recursive:true});win.show();
 /** 等待真实 IPC 与 React 状态更新，断言失败保留具体页面上下文。 */
 const run=(body:string)=>win.webContents.executeJavaScript(`(async()=>{
  const q=s=>document.querySelector(s),nav=i=>document.querySelectorAll('nav button')[i].click();
  const wait=async f=>{for(let i=0;i<120;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('默认模型验收超时：'+document.querySelector('main')?.innerText);};
  const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};
  ${body}
 })()`);
 await run(`await invoke('settings.set',{onboarded:true,theme:'sea'});nav(5);await wait(()=>q('.default-models')&&!q('.default-models').textContent.includes('正在加载'));if(!q('#default-text').disabled||!q('#default-video').disabled||!q('.default-models').textContent.includes('请先在上方连接'))throw Error('断连提示缺失');`);
 await writeFile(join(folder,'disconnected.png'),(await win.webContents.capturePage()).toPNG());
 await run(`await invoke('providers.configure',{provider:'deepseek',node:'global',key:'fixture-settings-582c'});try{await invoke('providers.grsai.connect',{token:'fixture-unknown-token',node:'global'});}catch{}const pending=(await invoke('settings.get',{})).grsaiPendingName;await invoke('providers.grsai.connect',{token:'fixture-grsai-token',node:'global',retryName:pending});nav(0);await wait(()=>q('.home-workspace'));nav(5);await wait(()=>q('.default-models')?.textContent.includes('离线验收'));`);
 await writeFile(join(folder,'retry.png'),(await win.webContents.capturePage()).toPNG());
 await run(`q('.default-model-message button').click();await wait(()=>q('#default-video').options.length>1&&!q('#default-video').disabled);if(q('.default-models').textContent.includes('离线验收'))throw Error('重试未清除错误');const catalog=await invoke('catalog.status',{});for(const key of ['imageGenerate','imageEdit','video']){for(const o of [...q('#default-'+key).options].filter(o=>o.value)){const m=catalog.models.find(m=>m.id===o.value);if(!m||(key==='video'?m.kind!=='video':m.kind!=='image'||!m.capabilities.modes.includes(key==='imageGenerate'?'text_to_image':'image_to_image')))throw Error('候选用途筛选错误');}}for(const key of ['text','imageGenerate','imageEdit','video']){const s=q('#default-'+key),o=[...s.options].find(o=>o.value&&!o.disabled);if(!o)throw Error('缺少候选 '+key);s.value=o.value;s.dispatchEvent(new Event('change',{bubbles:true}));await wait(async()=>!q('#default-'+key).disabled&&(await invoke('settings.get',{})).defaultModels[key]===o.value&&q('.default-model-feedback').textContent==='已保存');}nav(0);await wait(()=>q('.home-workspace'));nav(5);await wait(()=>q('#default-video')&&!q('#default-video').disabled);const saved=(await invoke('settings.get',{})).defaultModels;for(const key of Object.keys(saved)){if(q('#default-'+key).value!==saved[key])throw Error('选择未恢复');if(q('#default-'+key).options[0].text!=='请选择模型')throw Error('未选文案不统一');}`);
 for(const [width,height] of [[1440,878],[800,620]]){
  win.setContentSize(width,height);await new Promise(r=>setTimeout(r,400));
  await run(`window.scrollTo(0,0);const rect=s=>q(s).getBoundingClientRect(),card=rect('.default-model-card'),service=rect('.service-card'),near=(a,b)=>Math.abs(a-b)<2;const selects=[...q('.default-models').querySelectorAll('select')].map(e=>e.getBoundingClientRect());if(!near(card.left,service.left)||!near(card.right,service.right)||document.documentElement.scrollWidth>innerWidth)throw Error('卡片未对齐或横向溢出');if(${width}>840){if(selects.some(r=>!near(r.width,300)||!near(r.right,selects[0].right)))throw Error('下拉未统一300px对齐');if(rect('.theme-preview').top>=innerHeight)throw Error('首屏看不到主题预览');}else{if(selects.some(r=>r.width<250||r.right>card.right))throw Error('窄窗控件溢出');const row=q('.default-model-row');if(row.querySelector('label').getBoundingClientRect().bottom>row.querySelector('select').getBoundingClientRect().top)throw Error('窄窗未上下排列');window.scrollTo(0,document.documentElement.scrollHeight);if(!window.scrollY)throw Error('窄窗不能滚动');window.scrollTo(0,0);}`);
  await new Promise(r=>setTimeout(r,350));await writeFile(join(folder,width+'-settings.png'),(await win.webContents.capturePage()).toPNG());
  if(width===800){await run(`q('.default-models').scrollIntoView({block:'start'});`);await new Promise(r=>setTimeout(r,350));await writeFile(join(folder,'800-models.png'),(await win.webContents.capturePage()).toPNG());}
 }
 await run(`const defaults=(await invoke('settings.get',{})).defaultModels;await invoke('settings.set',{defaultModels:{...defaults,imageEdit:defaults.video}});nav(2);await wait(()=>q('.image-tabs'));[...q('.image-tabs').children].find(b=>b.textContent==='图生图').click();await wait(()=>q('.media-default-model')?.textContent.includes(defaults.video));if(!q('.media-default-model button')||!q('.generation-settings .primary')?.disabled&&![...document.querySelectorAll('button')].find(b=>b.textContent==='查看报价')?.disabled)throw Error('不兼容模型未阻止提交');q('.media-default-model button').click();await wait(()=>q('#default-imageEdit'));await invoke('settings.set',{defaultModels:defaults});`);
 console.log('PAPERBOAT_DEFAULT_MODELS_OK');
}

/** 发送真实鼠标与键盘输入，验证作品行状态及实际省略提示。 */
async function verifyRecentInteractions(win:BrowserWindow,folder:string,width:number){
 const web=win.webContents;
 win.show();win.focus();
 /** 等待导航及异步最近作品加载，避免固定延时与 IPC 竞争。 */
 const ready=()=>web.executeJavaScript(`(async()=>{for(let i=0;i<100;i++){if(document.querySelector('.home-work-row'))return;await new Promise(r=>setTimeout(r,30));}throw Error('作品行未加载');})()`);
 await ready();
 await web.executeJavaScript(`(()=>{
  const rows=[...document.querySelectorAll('.home-work-row')];
  for(const row of rows){const t=row.querySelector('strong');if(t.hasAttribute('title')!==(t.scrollWidth>t.clientWidth))throw Error('标题提示与省略状态不匹配');if(row.hasAttribute('title'))throw Error('整行不应提示');}
  if(rows[0].querySelector('strong').hasAttribute('title'))throw Error('短标题出现提示');
  document.querySelector('.tool-grid button:last-child').focus();
 })()`);
 web.debugger.attach('1.3');
 await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 await new Promise(r=>setTimeout(r,80));
 assert.equal(await web.executeJavaScript(`document.activeElement.matches('.home-work-row:focus-visible')`),true);
 await writeFile(join(folder,width+'-recent-focus.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG());
 // 在同一 Chromium 输入通道完成键盘激活，避免系统焦点改变事件目标。
 await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
 await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await new Promise(r=>setTimeout(r,300));
 assert.equal(await web.executeJavaScript(`document.querySelector('h1').textContent`),'写作');
 console.log('PAPERBOAT_RECENT_KEYBOARD_OPEN_OK',width);
 await web.executeJavaScript(`document.querySelector('nav button').click()`);
 await ready();
 await web.executeJavaScript(`(async()=>{document.querySelector('.home-work-row').scrollIntoView({block:'center'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
 // 等合成线程完成滚动后再命中坐标，避免窄窗仍用滚动前的命中区域。
 await new Promise(r=>setTimeout(r,350));
 const point=await web.executeJavaScript(`(()=>{const r=document.querySelector('.home-work-row').getBoundingClientRect();return {x:Math.round(r.x+15),y:Math.round(r.y+r.height/2)}})()`);
 // macOS 原生光标可覆盖注入 hover，使用 Chromium 输入通道派发真实指针事件。
 await web.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
 await web.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
 await new Promise(r=>setTimeout(r,100));
 assert.equal(await web.executeJavaScript(`document.querySelector('.home-work-row').matches(':hover')`),true);
 assert.equal(await web.executeJavaScript(`document.querySelector('.home-work-row').matches(':focus-visible')`),false);
 await writeFile(join(folder,width+'-recent-hover.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG());
 await web.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
 await web.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
 web.debugger.detach();
 await new Promise(r=>setTimeout(r,300));
 assert.equal(await web.executeJavaScript(`document.querySelector('h1').textContent`),'写作');
 await web.executeJavaScript(`document.querySelector('nav button').click()`);
 await ready();
 console.log('PAPERBOAT_RECENT_INPUT_OK',width);
}

/** 在真实窗口中检查六个页面，保存截图并拒绝页面横向溢出。 */
async function verifyLayouts(win:BrowserWindow,folder:string){
 await mkdir(folder,{recursive:true});win.show();
 await win.webContents.executeJavaScript(`(async()=>{
  const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};
  // 主题切换已由交互回归覆盖；截图固定配色再导航，避免与设置加载竞态。
  await invoke('providers.configure',{provider:'deepseek',node:'global',key:'fixture-settings-582c'});
  await invoke('settings.set',{theme:'sea',defaultModels:{text:'',imageGenerate:'nano-banana-2',imageEdit:'nano-banana-2',video:'wan-3.0'}});
  document.querySelectorAll('nav button')[5].click();
  for(let i=0;i<50&&!document.querySelector('.shell.theme-sea');i++)await new Promise(r=>setTimeout(r,40));
  if(!document.querySelector('.shell.theme-sea'))throw Error('未切换到截图使用的天空主题');
  const examples=[
   ['旧城区漫步','',''],['雨夜手记','',''],
   ['这是一份用来检查列表与顶栏省略的超长文稿标题，右侧重命名和删除图标必须始终保持固定位置','段落正文需要在原文内部滚动。\\n\\n'.repeat(100),'结果栏也应单独滚动。\\n\\n'.repeat(92)],
   ['海边的清晨','## 清晨的海岸\\n\\n清晨的海面很静，远处传来几声鸟鸣。\\n\\n**记录**\\n\\n- 防波堤上的潮声\\n- 慢慢变亮的天际线','## 潮水醒来\\n\\n天刚亮，海面泛起一层银光。\\n几声鸟鸣从码头那头传来。\\n\\n风绕过石墙，带来一点海盐的味道。']
  ];
  for(const [title,body,output] of examples){const d=await invoke('documents.create',{kind:'article',title});await invoke('documents.save',{id:d.id,revision:d.revision,fields:{title,body,output,idea:title==='海边的清晨'?'保留海岸描写，语气克制。':'',target:300}});}
  const video=await invoke('drafts.get',{kind:'video'});
  await invoke('drafts.save',{id:video.id,params:{...video.params,prompt:'1. 全景 黎明山间小站站台，天光微亮，旅客提着行李站在旧站牌下，缓慢推进。'.repeat(16)}});
  await invoke('documents.create',{kind:'article',title:'1'});

 })()`);
 for(const [width,height] of [[1440,900],[1280,800],[1024,768],[800,620]]){
  win.setContentSize(width,height);
  for(const [i,name] of ['home','article','image','video','usage','settings'].entries()){
   // 首页等页面保留三档回归，最小尺寸检查写作工作区。
   if(width===800&&name!=='article'&&name!=='home'&&name!=='settings')continue;
   const layout=await win.webContents.executeJavaScript(`(async()=>{
    document.querySelectorAll('nav button')[${i}].click();
    window.scrollTo(0,0);await new Promise(r=>setTimeout(r,300));
    if(${name==='home'}){
     const hero=document.querySelector('.hero').getBoundingClientRect();
     if(hero.height<175||hero.height>190)throw Error('home hero height');
     if(document.querySelectorAll('.tool-grid button').length!==3)throw Error('home entry count');
     const panels=[...document.querySelector('.home-bottom').children].map(e=>e.getBoundingClientRect());
     if(${width>=1280}&&Math.abs(panels[0].top-panels[1].top)>1)throw Error('home panels alignment');
    }
    if(${name==='article'}){
     const q=s=>document.querySelector(s), rect=s=>q(s).getBoundingClientRect();
     const near=(a,b)=>Math.abs(a-b)<=1;
     const history=()=>[...document.querySelectorAll('.history-item')];
     const until=async f=>{for(let i=0;i<60;i++){if(f())return;await new Promise(r=>setTimeout(r,35));}throw Error('写作布局状态未就绪');};
     history().find(b=>b.title.startsWith('这是一份')).click();
     await until(()=>q('.writing-title h2')?.title.startsWith('这是一份'));
     const current=q('.history-item[aria-current]');
     if(current.querySelector('strong').scrollWidth<=current.querySelector('strong').clientWidth||!near(rect('.history-row:has([aria-current]) .history-actions').right,rect('.history-row:has([title="雨夜手记"]) .history-actions').right))throw Error('长标题没有省略，或行操作位置未固定');
     if(!q('.writing-topic textarea')?.checkVisibility()||q('.writing-generation select'))throw Error('起稿主题未展开或旧任务入口残留');
     if(q('.writing-result'))q('[aria-label="收起 AI 结果"]').click();
     if(q('.writing-source').getBoundingClientRect().width<q('.writing-panes').getBoundingClientRect().width-2)throw Error('默认正文未占满主区');
     history().find(b=>b.title==='海边的清晨').click();
     await until(()=>q('.writing-title h2')?.title==='海边的清晨'&&q('.writing-source .tiptap h2'));
     const controls=[...document.querySelectorAll('.writing-generation :is(input,button)')].map(x=>x.getBoundingClientRect());
     if(controls.some(x=>x.right>innerWidth||x.width<1))throw Error('写作生成控件溢出窗口');
     if(!near(rect('.history').top,rect('.writing-settings').top)||!near(rect('.history').bottom,rect('.writing-panes').bottom))throw Error('文稿列表未贯穿主区');
     if(document.documentElement.scrollHeight>innerHeight+1||innerHeight!==${height})throw Error('写作区未在指定视口内完整展示：'+JSON.stringify({viewport:[innerWidth,innerHeight],scroll:document.documentElement.scrollHeight,main:rect('main').toJSON(),rail:rect('.rail').toJSON(),expected:${height}}));
    }
    return {actual:innerWidth,root:document.documentElement.scrollWidth,main:document.querySelector('main').scrollWidth,available:document.querySelector('main').clientWidth,title:document.querySelector('h1').textContent};
   })()`);
   await win.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
   const file=join(folder,`layout-${width}-${name}.png`);
   await writeFile(file,(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG(),{flag:'wx'});
   assert.equal(layout.actual,width,`窗口尺寸 ${name}`);
   assert.ok(layout.root<=layout.actual+1&&layout.main<=layout.available+1,`${width} ${name} 横向溢出：${JSON.stringify(layout)}`);
   if(name==='home'){
    await win.webContents.executeJavaScript(`(()=>{
     const rows=[...document.querySelectorAll('.home-work-row')];
     for(const row of rows){const title=row.querySelector('strong'),kind=row.querySelector('span'),time=row.querySelector('time');if(title.getBoundingClientRect().right>kind.getBoundingClientRect().left||kind.getBoundingClientRect().right>time.getBoundingClientRect().left)throw Error('recent metadata overlap');if(getComputedStyle(title).whiteSpace!=='nowrap')throw Error('recent wrapping');}
    })()`);
   }
   if((width===1440||width===800)&&name==='home')await verifyRecentInteractions(win,folder,width);
   if(width===1440&&name==='home'){
    const web=win.webContents;web.debugger.attach('1.3');
    try{
     await web.debugger.sendCommand('DOM.enable');await web.debugger.sendCommand('CSS.enable');
     const {root}=await web.debugger.sendCommand('DOM.getDocument');
     const {nodeId}=await web.debugger.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector:'.tool-grid button:last-child'});
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
     const normal=await web.executeJavaScript(`(()=>{const c=[...document.querySelectorAll('.tool-grid button')];if(c.some(b=>b.hasAttribute('aria-current')||b.hasAttribute('aria-pressed')))throw Error('persistent card selection');return getComputedStyle(c[2]).backgroundColor})()`);
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['hover']});
     assert.notEqual(await web.executeJavaScript(`getComputedStyle(document.querySelector('.tool-grid button:last-child')).backgroundColor`),normal);
     await writeFile(join(folder,'home-card-hover.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG());
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
     assert.equal(await web.executeJavaScript(`getComputedStyle(document.querySelector('.tool-grid button:last-child')).outlineStyle`),'solid');
     await writeFile(join(folder,'home-card-focus.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG());
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
    }finally{web.debugger.detach();}
   }
   if(width===1440&&name==='article'){
    const web=win.webContents;
    const visible=()=>web.executeJavaScript(`getComputedStyle(document.querySelector('button[aria-label="复制正文"]+.writing-tooltip')).visibility==='visible'`);
    // 在 Chromium 锁定悬停状态，避免 macOS 窗口聚焦时的系统鼠标移动中断计时。
    web.debugger.attach('1.3');
    try{
     await web.debugger.sendCommand('DOM.enable');await web.debugger.sendCommand('CSS.enable');
     const {root}=await web.debugger.sendCommand('DOM.getDocument');
     const {nodeId}=await web.debugger.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector:'.writing-action:has(>button[aria-label="复制正文"])'});
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['hover']});
     await new Promise(resolve=>setTimeout(resolve,180));assert.equal(await visible(),false,'悬停未满 500 ms 不显示提示');
     for(let i=0;i<20&&!await visible();i++)await new Promise(resolve=>setTimeout(resolve,50));
     assert.equal(await visible(),true,'悬停 500 ms 后显示提示');
     await web.debugger.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
    }finally{web.debugger.detach();}
    await web.executeJavaScript(`document.querySelector('.writing-topic textarea').focus()`);
    assert.equal(await visible(),false,'移开鼠标后隐藏提示');
    await writeFile(join(folder,'1440-article-requirements.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG(),{flag:'wx'});
    // 使用真实弹窗截屏，生成确认不提交请求。
    for(const [trigger,title,filename] of [['.history .primary','新建写作文稿','1440-article-new.png'],['.writing-generation .primary','确认生成','1440-article-confirm.png']]){
     await web.executeJavaScript(`(async()=>{document.querySelector(${JSON.stringify(trigger)}).click();for(let i=0;i<40;i++){if(document.querySelector('dialog[open][aria-label="'+${JSON.stringify(title)}+'"]'))return;await new Promise(r=>setTimeout(r,30));}throw Error('截图弹窗未打开');})()`);
     await writeFile(join(folder,filename),(await web.capturePage(undefined,{stayAwake:true})).toPNG(),{flag:'wx'});
     await web.executeJavaScript(`(async()=>{[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent.trim()==='取消').click();await new Promise(r=>setTimeout(r,80));})()`);
    }
   }
   if(width===1024&&name==='article'){
    await win.webContents.executeJavaScript(`(async()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='查看 AI 结果').click();await new Promise(r=>setTimeout(r,80));document.querySelector('.writing-view-tabs').children[1].click();await new Promise(r=>setTimeout(r,100));if(!document.querySelector('.writing-result .tiptap h2')?.checkVisibility()||document.querySelector('.writing-source').checkVisibility())throw Error('单栏切换没有展示保留的 AI 结果');})()`);
    await writeFile(join(folder,'1024-article-result.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG(),{flag:'wx'});
   }
  }
 }
 await win.webContents.executeJavaScript(`(async()=>{document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,200));const original=window.confirm;window.confirm=()=>true;[...document.querySelectorAll('button')].find(b=>b.textContent==='断开连接').click();for(let i=0;i<80;i++){const r=await window.zhizhou.invoke('settings.get',{});if(!r.data.profiles.find(p=>p.provider==='grsai').configured){window.confirm=original;return;}await new Promise(r=>setTimeout(r,50));}throw Error('断开未生效');})()`);
 console.log('PAPERBOAT_SETTINGS_DISCONNECT_OK');
 console.log('PAPERBOAT_LAYOUT_OK');
}

/** 实际 Electron 窗口截图，使用隔离 Mock 作品而非视觉稿伪造数据。 */
async function captureImageWorkspace(win:BrowserWindow,folder:string){
 await mkdir(folder,{recursive:true});win.setSize(1440,960);win.show();
 await win.webContents.executeJavaScript(`document.querySelectorAll('nav button')[2].click()`);
 await new Promise(r=>setTimeout(r,500));
 for(const [label,name] of [['文生图','image-text'],['图生图','image-reference'],['P图','image-edit']]){
 await win.webContents.executeJavaScript(`(async()=>{const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);button(${JSON.stringify(label)}).click();await new Promise(r=>setTimeout(r,120));if(${JSON.stringify(label)}==='图生图'){document.querySelector('.record-thumbnail,.asset').click();await new Promise(r=>setTimeout(r,100));button('作为参考图').click();}if(${JSON.stringify(label)}==='P图'){const select=document.querySelector('select[aria-label="从作品打开"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,select.options[1].value);select.dispatchEvent(new Event('change',{bubbles:true}));}})()`);
 await new Promise(r=>setTimeout(r,350));await writeFile(join(folder,name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());
 }
 console.log('PAPERBOAT_IMAGE_SCREENSHOTS_OK');
}

/** 离线账本覆盖分页、空态、详情、跨页文件导出与余额失败保留。 */
async function verifyUsageWorkspace(win:BrowserWindow){
 win.show();win.focus();
 const db=await openStore(process.env.PAPERBOAT_SMOKE_DATA!);
 const ids:string[]=[];
 for(let i=0;i<23;i++){const id=crypto.randomUUID();ids.push(id);const row:Usage={id,at:new Date(Date.now()-i*1000).toISOString(),service:'DeepSeek',source:'真实',model:'usage-fixture',state:'待核对',tokens:123, ...(i===0?{cost:0,costUnit:'CNY'}:i===1?{cost:0.000001,costUnit:'CNY'}:i===2?{costMissing:'not_provided'}:{})};db.insert('usage',id,row);}
 for(const operation of ['draft','初稿','shots','expand']){const id=crypto.randomUUID();db.insert('usage',id,{id,at:new Date().toISOString(),service:'DeepSeek',source:'真实',model:'deepseek-flash-very-long-model-name-for-narrow-window',state:'待核对',operation,tokens:123,inputTokens:100,outputTokens:23} satisfies Usage);}
 db.close();
 const folder=process.env.PAPERBOAT_QA_SCREENSHOTS;
 const target=join(process.env.PAPERBOAT_SMOKE_DATA!,'usage-export.csv');
 const original=dialog.showSaveDialog;
 dialog.showSaveDialog=(async()=>({canceled:false,filePath:target})) as typeof dialog.showSaveDialog;
 try{
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),buttons=()=>[...document.querySelectorAll('button')],b=t=>buttons().find(x=>x.textContent.trim()===t);
 const wait=async f=>{for(let i=0;i<100;i++){if(await f())return;await new Promise(r=>setTimeout(r,40));}throw Error('usage wait');};
 const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};await invoke('providers.configure',{provider:'deepseek',node:'global',key:'fixture-usage-balance'});await invoke('providers.balance',{provider:'deepseek',refresh:true});await invoke('settings.set',{theme:'sea'});document.querySelectorAll('nav button')[5].click();await wait(()=>q('.shell.theme-sea'));document.querySelectorAll('nav button')[4].click();await wait(()=>q('.usage-table tbody tr'));
 if(q('.usage-table th').textContent!=='时间'||document.querySelectorAll('.usage-table th').length!==6)throw Error('usage columns');
 const select=q('[aria-label="任务"]');select.value='未知任务';select.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>q('.usage-history').textContent.includes('共 23 条记录'));
 if(document.querySelectorAll('.usage-table tbody tr').length!==10)throw Error('page size');
 if(!q('.usage-table').textContent.includes('¥0.000001')||!q('.usage-table').textContent.includes('¥0.00'))throw Error('cost precision');
 b('下一页').click();await wait(()=>q('.usage-history').textContent.includes('2 / 3'));
 b('导出 CSV').click();await wait(()=>!buttons().some(x=>x.textContent==='正在导出…'));
 b('查看').click();await wait(()=>q('dialog'));if(!q('dialog').textContent.includes('UTC')||!q('dialog').textContent.includes('--')||q('dialog').querySelector('.usage-cost-reason'))throw Error('usage detail');q('dialog [aria-label="关闭"]').click();
 const service=q('[aria-label="服务"]');service.value='Grsai';service.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>q('.usage-history').textContent.includes('共 0 条记录'));if(!q('.usage-history').textContent.includes('1 / 1'))throw Error('filter page reset');
 b('重置').click();await wait(()=>q('.usage-table tbody tr'));
 const tasks=q('[aria-label="任务"]');if([...tasks.options].some(x=>['draft','shots','expand'].includes(x.textContent)))throw Error('raw task labels');
 service.value='DeepSeek';service.dispatchEvent(new Event('change',{bubbles:true}));tasks.value='初稿';tasks.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>document.querySelectorAll('.usage-table tbody tr').length===2);
 b('查看').click();await wait(()=>q('dialog'));if(!q('dialog').textContent.includes('初稿')||!q('dialog').textContent.includes('输入 token')||!q('dialog').textContent.includes('输出 token'))throw Error('legacy detail tokens');if(q('dialog').querySelector('.usage-cost-reason'))throw Error('unknown cost should not explain');q('dialog [aria-label="关闭"]').click();
 await wait(()=>!q('dialog'));const help=q('[aria-label="费用说明"]');help.focus();if(q('#usage-cost-help').textContent!=='-- 表示暂无可确认的费用')throw Error('cost tooltip copy');if(getComputedStyle(q('#usage-cost-help')).display==='none')throw Error('keyboard tooltip');help.blur();
 b('重置').click();await wait(()=>q('.usage-table tbody tr'));
 const cards=[...document.querySelectorAll('.usage-balance')];await wait(()=>cards.every(c=>c.getAttribute('aria-busy')==='false'));
 if(Math.abs(cards[0].querySelector('.usage-updated').getBoundingClientRect().bottom-cards[1].querySelector('.usage-updated').getBoundingClientRect().bottom)>1)throw Error('balance timestamps alignment');if(!cards[1].textContent.includes('¥11.38'))throw Error('cached usage balance');const prior=cards[1].textContent;const grsai=cards[0].textContent;cards[1].querySelector('button').click();await wait(()=>cards[1].getAttribute('aria-busy')==='false');if(cards[0].textContent!==grsai)throw Error('independent refresh');
 if(prior.includes('¥')&&!cards[1].textContent.includes('¥'))throw Error('lost cached balance');
 })()`);
 const csv=await (await import('node:fs/promises')).readFile(target,'utf8');assert.equal(csv.split('\r\n').length,24);assert.ok(csv.includes('0.000001'));assert.ok(csv.includes('UTC'));
 if(folder){await mkdir(folder,{recursive:true});for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,200));await win.webContents.executeJavaScript(`(()=>{const t=document.querySelector('.table-scroll');if(${width}===800&&t.scrollWidth<=t.clientWidth)throw Error('missing horizontal scroll');})()`);await writeFile(join(folder,width+'-usage-verified.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}}
 if(folder){await win.webContents.executeJavaScript(`(()=>{document.querySelector('.usage-table .usage-link').click();})()`);await new Promise(r=>setTimeout(r,100));await writeFile(join(folder,'usage-detail.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());await win.webContents.executeJavaScript(`document.querySelector('dialog [aria-label="关闭"]').click()`);}
 console.log('PAPERBOAT_USAGE_OK');
 }finally{dialog.showSaveDialog=original;}
}

/** 聚焦本轮写作流程，分别实拍默认正文、AI结果与模型异常的宽窄布局。 */
async function verifyWritingLayouts(win:BrowserWindow,folder:string){
 win.show();win.focus();
 await win.webContents.executeJavaScript(`(async()=>{
  const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};
  await invoke('settings.set',{theme:'sea',defaultModels:{text:'',imageGenerate:'nano-banana-2',imageEdit:'nano-banana-2',video:'wan-3.0'}});
  const d=await invoke('documents.create',{kind:'article',title:'海边民宿介绍'});await invoke('documents.save',{id:d.id,revision:d.revision,fields:{title:d.title,body:'',idea:'写一段海边民宿的介绍，语气自然',target:100}});
  document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,150));document.querySelectorAll('nav button')[1].click();
  for(let i=0;i<80;i++){const b=document.querySelector('.history-item[title="海边民宿介绍"]');if(b){b.click();break;}await new Promise(r=>setTimeout(r,30));}
 })()`);
 /** 每次捕获前核对页面状态并等待绘制，避免把上页缓存截图误作验收。 */
 async function capture(name:string){await win.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))`);await new Promise(r=>setTimeout(r,120));await writeFile(join(folder,name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 for(const [width,height] of [[1440,900],[1024,768],[800,620]]){
  win.setContentSize(width,height);
  await win.webContents.executeJavaScript(`(async()=>{
   const q=s=>document.querySelector(s),wait=async f=>{for(let i=0;i<80;i++){if(f())return;await new Promise(r=>setTimeout(r,30));}throw Error('写作截图状态未就绪');};
   await wait(()=>q('.writing-title h2')?.textContent==='海边民宿介绍');
   q('[aria-label="收起 AI 结果"]')?.click();await wait(()=>!q('.writing-result'));
   if(q('.writing-result')||Math.abs(q('.writing-source').getBoundingClientRect().width-q('.writing-panes').getBoundingClientRect().width)>2)throw Error('默认正文未占满');
   if(document.documentElement.scrollWidth>innerWidth||document.documentElement.scrollHeight>innerHeight+1)throw Error('默认写作布局溢出');
  })()`);
  await capture(width+'-writing-default');
  await win.webContents.executeJavaScript(`(async()=>{
   const q=s=>document.querySelector(s),button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
   button('生成初稿').click();for(let i=0;i<80&&!button('确认生成');i++)await new Promise(r=>setTimeout(r,30));button('确认生成').click();
   for(let i=0;i<80&&!q('.writing-result .tiptap');i++)await new Promise(r=>setTimeout(r,30));
   if(!button('写入正文')||q('.writing-source .tiptap').textContent.trim())throw Error('结果缺少写入操作或已改正文');
   if(!button('写入正文').checkVisibility())throw Error('窄窗结果应用不可见');
   if(document.documentElement.scrollWidth>innerWidth||document.documentElement.scrollHeight>innerHeight+1)throw Error('结果布局溢出');
   if(getComputedStyle(q('.writing-view-tabs')).display!=='none'){q('.writing-view-tabs button:first-child').click();await new Promise(r=>requestAnimationFrame(()=>r(true)));if(!q('.writing-source').checkVisibility())throw Error('不能返回正文');q('.writing-view-tabs button:last-child').click();}
  })()`);
  await capture(width+'-writing-result');
 }
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t),wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(r=>setTimeout(r,25));}throw Error('采纳后编辑未就绪');};
 const header=q('.writing-result .writing-pane-heading');if(!header.contains(button('写入正文'))||!header.querySelector('[aria-label="收起 AI 结果"]'))throw Error('结果采纳未置顶');
 button('收起').click();await wait(()=>!q('.writing-result'));if(!q('.writing-source .writing-result-open'))throw Error('正文工具栏缺少查看结果');button('查看 AI 结果').click();await wait(()=>q('.writing-result .tiptap'));
 button('写入正文').click();await wait(()=>!q('.writing-topic')&&document.activeElement?.closest('.writing-source'));
 document.execCommand('insertText',false,'继续编辑验收');await wait(()=>q('.writing-source .tiptap').textContent.includes('继续编辑验收'));
 button('查看 AI 结果').click();await wait(()=>button('已写入'));if(button('插入')||button('写入正文'))throw Error('采纳结果可重复插入');
 q('.writing-result summary').click();const menu=q('.writing-result .writing-more>div');if([...menu.querySelectorAll('button')].map(b=>b.textContent).join(',')!=='复制,清空结果')throw Error('结果菜单多余操作');
 button('收起').click();q('.writing-source .tiptap').focus();q('.writing-source .tiptap').dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:true,bubbles:true,cancelable:true}));await wait(()=>!q('.writing-source .tiptap').textContent.includes('继续编辑验收'));q('.writing-source .tiptap').dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:true,bubbles:true,cancelable:true}));await wait(()=>!q('.writing-source .tiptap').textContent.trim());
 button('展开起稿').click();await wait(()=>q('.writing-topic textarea'));if(q('.writing-topic textarea').value!=='写一段海边民宿的介绍，语气自然'||q('.writing-generation input').value!=='100')throw Error('折叠丢失起稿参数');
 })()`);
 await win.webContents.executeJavaScript(`(async()=>{const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);button('查看 AI 结果').click();for(let i=0;i<80&&!document.querySelector('.writing-result .writing-pane-heading');i++)await new Promise(r=>setTimeout(r,25));const header=document.querySelector('.writing-result .writing-pane-heading');for(const b of header.querySelectorAll('button')){if(!b.checkVisibility())continue;const r=b.getBoundingClientRect();if(r.right>innerWidth||r.left<header.getBoundingClientRect().left)throw Error('窄窗采纳按钮溢出');}})()`);
 await capture('800-writing-filled-result');
 await win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t),wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(r=>setTimeout(r,25));}throw Error('主题校验超时');},set=v=>{const el=q('.writing-topic textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));};b('收起').click();set('11');await new Promise(r=>setTimeout(r,50));b('生成初稿').click();await wait(()=>q('#writing-topic-error'));if(q('.writing-topic textarea').value!=='11'||b('确认生成'))throw Error('数字输入未保留或仍然发送');set('写春雨');await new Promise(r=>setTimeout(r,50));b('生成初稿').click();await wait(()=>b('确认生成'));b('确认生成').click();await wait(()=>q('.writing-result .tiptap')?.textContent.includes('写春雨'));const before=q('.writing-source .tiptap').textContent;q('.writing-result summary').click();b('清空结果').click();await wait(()=>b('确认清空'));b('确认清空').click();await wait(()=>!q('.writing-result .tiptap').textContent.trim());if(q('.writing-source .tiptap').textContent!==before)throw Error('清空结果影响正文');})()`);
 console.log('PAPERBOAT_WRITING_LAYOUT_OK');
}

/** 实际重载渲染器，验证首页指定、跨工作台记忆、失效回退和无文稿空态。 */
async function verifyWritingRestoration(win:BrowserWindow){
 const web=win.webContents;
 await web.executeJavaScript(`(async()=>{const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};await invoke('documents.create',{kind:'article',title:'恢复指定文稿'});await new Promise(r=>setTimeout(r,5));await invoke('documents.create',{kind:'article',title:'恢复最近文稿'});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,100));document.querySelectorAll('nav button')[0].click();})()`);
 /** 等待真实路由和异步仓库读取完成，不以固定延迟判断恢复成功。 */
 async function run(script:string){await web.executeJavaScript(`(async()=>{const wait=async f=>{for(let i=0;i<120;i++){if(await f())return;await new Promise(r=>setTimeout(r,25));}throw Error('文稿恢复超时: '+document.querySelector('main')?.innerText.slice(0,450));};const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};${script}})()`);}
 await run(`await wait(()=>[...document.querySelectorAll('.home-work-row')].some(b=>b.querySelector('strong').textContent==='恢复指定文稿'));[...document.querySelectorAll('.home-work-row')].find(b=>b.querySelector('strong').textContent==='恢复指定文稿').click();await wait(()=>document.querySelector('.writing-title h2')?.textContent==='恢复指定文稿');document.querySelectorAll('nav button')[2].click();await wait(()=>document.querySelector('h1')?.textContent==='图像');`);
 await new Promise<void>(resolve=>{web.once('did-finish-load',()=>resolve());web.reload();});
 await run(`await wait(()=>document.querySelector('nav'));document.querySelectorAll('nav button')[1].click();await wait(()=>document.querySelector('.writing-title h2')?.textContent==='恢复指定文稿');const row=(await invoke('documents.list',{kind:'article',query:'恢复指定文稿'}))[0];await invoke('documents.remove',{id:row.id});`);
 await new Promise<void>(resolve=>{web.once('did-finish-load',()=>resolve());web.reload();});
 await run(`await wait(()=>document.querySelector('nav'));document.querySelectorAll('nav button')[1].click();await wait(()=>document.querySelector('.writing-title h2')?.textContent==='恢复最近文稿');document.querySelector('.history-row summary').click();[...document.querySelectorAll('button')].find(b=>b.textContent==='删除').click();await wait(()=>document.querySelector('dialog'));[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='确认删除').click();await wait(()=>document.querySelector('.writing-empty button')?.textContent==='新建文稿');if(document.querySelectorAll('.history-item').length)throw Error('无稿空态残留文稿');`);
 await run(`document.querySelectorAll('nav button')[0].click();await wait(()=>document.querySelector('.home-workspace'));`);
 console.log('PAPERBOAT_WRITING_RESTORE_OK');
}

/** 在宽窄窗口检查首行和滚动末行菜单，验证文本尺寸、方向与键盘关闭。 */
async function verifyHistoryMenus(win:BrowserWindow,folder:string){
 const web=win.webContents;win.show();win.focus();
 await web.executeJavaScript(`(async()=>{const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;};for(let i=0;i<14;i++){await invoke('documents.create',{kind:'article',title:'菜单验收 '+i});await new Promise(r=>setTimeout(r,2));}document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,100));document.querySelectorAll('nav button')[1].click();})()`);
 for(const [width,height] of [[1440,900],[800,620]]){
  win.setContentSize(width,height);
  for(const edge of ['first','last']){
   await web.executeJavaScript(`(async()=>{
    const wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(r=>setTimeout(r,25));}throw Error('菜单状态未就绪');};
    await wait(()=>document.querySelectorAll('.history-row').length>=14);
    const rows=document.querySelectorAll('.history-row'),row=rows[${edge==='first'}?0:rows.length-1],details=row.querySelector('details'),trigger=details.querySelector('summary');
    row.scrollIntoView({block:'nearest'});trigger.click();await wait(()=>details.open);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))));
    const menu=details.querySelector('div'),rect=menu.getBoundingClientRect(),source=trigger.getBoundingClientRect(),bounds=document.querySelector('.history-list').getBoundingClientRect();
    if(rect.width<110||rect.left<bounds.left-1||rect.right>bounds.right+1||rect.top<bounds.top-1||rect.bottom>bounds.bottom+1)throw Error('菜单尺寸或裁切边界错误 '+JSON.stringify({rect:rect.toJSON(),bounds:bounds.toJSON()}));
    if(!(rect.top>=source.bottom||rect.bottom<=source.top))throw Error('菜单覆盖触发按钮');
    for(const button of menu.querySelectorAll('button'))if(button.clientWidth<90||button.clientHeight<32||button.scrollWidth>button.clientWidth)throw Error('文字菜单仍继承图标尺寸');
   })()`);
   await new Promise(r=>setTimeout(r,100));await writeFile(join(folder,width+'-history-menu-'+edge+'.png'),(await web.capturePage(undefined,{stayAwake:true})).toPNG());
   await web.executeJavaScript(`(()=>{const details=document.querySelector('.history-actions[open]');details.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));if(details.open||document.activeElement!==details.querySelector('summary'))throw Error('Escape未关闭菜单并恢复焦点');})()`);
  }
 }
 console.log('PAPERBOAT_HISTORY_MENU_OK');
}

/** 从真实任务进入四个记录操作，并检查不兼容参数、缺模型和窄窗。 */
async function verifyImageFinal(win:BrowserWindow){
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t||b.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('图像专项超时 '+document.querySelector('main')?.innerText.slice(-800));};
 await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,120));document.querySelectorAll('nav button')[2].click();await wait(()=>q('.generation-record[data-job]'));
 const first=q('.generation-record[data-job]'),id=first.dataset.job,job=(await invoke('jobs.list',{kind:'image'})).find(j=>j.id===id);if(document.querySelectorAll('[data-job="'+id+'"]').length!==1)throw Error('任务重复');
 first.querySelector('.record-thumbnail').click();await wait(()=>q('dialog .result-preview'));b('关闭').click();
 [...q('[data-job="'+id+'"]').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='复用参数').click();await wait(()=>q('.studio textarea').value===job.quote.params.prompt);
 q('[data-job="'+id+'"] summary').click();[...q('[data-job="'+id+'"]').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='用作参考图').click();await wait(()=>q('.reference-input .mini'));if(!q('.mini').src.includes(job.assetId))throw Error('参考图错位');
 q('[data-job="'+id+'"] summary').click();[...q('[data-job="'+id+'"]').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='去 P 图').click();await wait(()=>q('.editor-sidebar'));if(q('.editor-sidebar button[aria-pressed="true"]').textContent!=='基础调整')throw Error('未默认基础调整');
 b('图生图').click();await wait(()=>q('.reference-input'));const d=await invoke('drafts.get',{kind:'image'});await invoke('drafts.save',{id:d.id,params:{...d.params,resolution:'旧清晰度',references:Array(8).fill(job.assetId)}});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,120));document.querySelectorAll('nav button')[2].click();await wait(()=>q('.reference-input .mini'));await wait(()=>q('main')?.textContent.includes('需要重选'));if(document.querySelectorAll('.reference-input .mini').length!==8||!b('生成图片').disabled)throw Error('超限素材丢失或可提交');
 await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'',imageEdit:'',video:'fixture-video'}});q('.media-default-model button').click();await wait(()=>q('#default-imageEdit'));document.querySelectorAll('nav button')[2].click();await wait(()=>q('.media-default-model')?.textContent.includes('尚未配置'));if(q('.studio textarea').value!==d.params.prompt||!b('生成图片').disabled)throw Error('设置恢复失败');
 b('查看全部').click();await wait(()=>q('dialog .generation-records'));b('关闭').click();
 })()`);
 const db=await openStore(process.env.PAPERBOAT_SMOKE_DATA!);const original=db.list<import('../shared/media').Job>('jobs').find(x=>x.value.state==='ready'&&x.value.quote.params.kind==='image')!.value;
 for(const state of ['running','provider_failed','submission_unknown'] as const){const id=crypto.randomUUID();db.insert('jobs',id,{...original,id,state,assetId:undefined,paused:state==='running',progress:state==='running'?37:undefined,at:new Date(Date.now()+1000).toISOString(),note:state==='provider_failed'?'离线验收：服务繁忙':undefined});}db.close();
 await new Promise(r=>setTimeout(r,1600));await win.webContents.executeJavaScript(`(()=>{const rows=[...document.querySelectorAll('.generation-record')];if(!rows.some(r=>r.textContent.includes('生成中'))||!rows.some(r=>r.textContent.includes('服务繁忙')&&r.querySelector('[aria-label="重试"]')))throw Error('运行或失败记录缺失');const unknown=rows.find(r=>r.textContent.includes('接收状态未知'));if(!unknown||unknown.querySelector('[aria-label="继续查询"]')||!unknown.querySelector('[aria-label="如何确认提交结果"]')||!rows.some(r=>r.textContent.includes('37%')))throw Error('未知状态或真实进度反馈不正确');})()`);
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,250));await win.webContents.executeJavaScript(`(()=>{if(document.documentElement.scrollWidth>innerWidth)throw Error('图像横向溢出');})()`);await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-image-states.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 console.log('PAPERBOAT_IMAGE_FINAL_OK');
}

/** 使用隔离任务实际走通缺模型润色、缩略选图与本地调整另存三条流程。 */
async function verifyImagePolish(win:BrowserWindow){
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('图像交互优化超时 '+document.querySelector('main')?.innerText.slice(-1000));},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));},nav=i=>document.querySelectorAll('nav button')[i].click();
 await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'',imageEdit:'fixture-image',video:'fixture-video'}});nav(5);await new Promise(r=>setTimeout(r,100));nav(2);await wait(()=>b('文生图'));b('文生图').click();await wait(()=>q('.studio textarea'));set(q('.studio textarea'),'海边民宿，自然光');await wait(()=>q('.media-default-model')?.textContent.includes('尚未配置'));if([...document.querySelectorAll('.generation-size select')].some(x=>!x.disabled))throw Error('缺模型控件可用');await wait(()=>!b('润色描述').disabled);b('润色描述').click();await wait(()=>b('使用建议'));if(q('.studio textarea').value!=='海边民宿，自然光')throw Error('润色未确认就覆盖');b('使用建议').click();await wait(()=>q('.studio textarea').value.includes('光线'));const polished=q('.studio textarea').value;await wait(async()=> (await invoke('drafts.get',{kind:'image'})).params.prompt===polished);q('.media-default-model button').click();await wait(()=>q('#default-imageGenerate'));await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});nav(2);await wait(()=>q('.studio textarea')?.value===polished&&!b('生成图片').disabled);if(q('.generation-size select').disabled)throw Error('能力未刷新');b('生成图片').click();await wait(()=>b('确认提交'));b('确认提交').click();await wait(()=>!document.querySelector('dialog[open]'));await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.state==='ready'&&j.quote.params.prompt===polished));
 b('图生图').click();await wait(()=>q('.reference-input')?.textContent.includes('添加至少 1 张参考图'));await wait(()=>!q('.media-default-model'));if(!b('生成图片').disabled||q('.studio textarea').placeholder!=='保留人物和构图，把背景换成雨夜')throw Error('零参考状态错误');b('从生成记录选图').click();await wait(()=>q('.reference-picker button img'));q('.reference-picker button').click();await wait(()=>q('.reference-input .mini'));set(q('.studio textarea'),'保留构图，改为雨夜');await wait(async()=> (await invoke('drafts.get',{kind:'image'})).params.prompt.includes('雨夜'));let d=await invoke('drafts.get',{kind:'image'});const ref=d.params.references[0];await invoke('drafts.save',{id:d.id,params:{...d.params,references:[ref,ref,ref]}});nav(5);await new Promise(r=>setTimeout(r,100));nav(2);await wait(()=>q('.reference-input')?.textContent.includes('超出 1 张'));if(!b('生成图片').disabled)throw Error('超限仍可提交');b('移除参考图 3').click();await wait(()=>!b('生成图片').disabled);b('生成图片').click();await wait(()=>b('确认提交'));b('确认提交').click();await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.state==='ready'&&j.quote.params.prompt.includes('雨夜')));
 const rows=await invoke('jobs.list',{kind:'image'}),job=rows.find(j=>j.state==='ready'&&j.quote.params.prompt.includes('雨夜'));b('查看全部').click();await wait(()=>q('dialog [data-job="'+job.id+'"] summary'));q('dialog [data-job="'+job.id+'"] summary').click();[...q('dialog [data-job="'+job.id+'"]').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='去 P 图').click();await wait(()=>q('.editor-sidebar button[aria-pressed="true"]')?.textContent==='基础调整'&&q('.image-pixel-stage img')?.naturalWidth);
 const before=await invoke('assets.list',{}),source=before.find(a=>a.id===job.assetId),ranges=[...document.querySelectorAll('.editor-sidebar input[type="range"]')];await wait(()=>q('.crop-overlay'));const overlay=q('.crop-overlay'),box=overlay.getBoundingClientRect(),pointer=(target,type,x,y)=>target.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,clientX:box.x+box.width*x,clientY:box.y+box.height*y}));pointer(q('.crop-se'),'pointerdown',1,1);pointer(overlay,'pointermove',.5,.5);pointer(overlay,'pointerup',.5,.5);set(ranges[0],'120');b('旋转 90° · 当前 0°').click();q('[role="switch"]').click();await wait(()=>!q('.image-pixel-stage img').style.filter);b('重置').click();await wait(()=>ranges[0].value==='100'&&ranges[1].value==='100'&&!q('[role="switch"]').checked);set(ranges[0],'50');set(ranges[1],'120');b('旋转 90° · 当前 0°').click();q('[role="switch"]').click();b('另存调整结果').click();await wait(async()=> (await invoke('assets.list',{})).length>before.length);const after=await invoke('assets.list',{}),saved=after.find(a=>!before.some(x=>x.id===a.id));if(!after.some(a=>a.id===source.id&&a.sha256===source.sha256))throw Error('原图改变');if(saved.width!==Math.round(source.height*.5)||saved.height!==Math.round(source.width*.5)||saved.sha256===source.sha256)throw Error('对比模式保存未使用实际裁剪旋转');b('局部修图 · 仅预览选区').click();await wait(()=>q('.editor-sidebar')?.textContent.includes('当前仅支持本地圈选预览'));if(!q('.editor-sidebar').textContent.includes('当前仅支持本地圈选预览')||q('.editor-sidebar textarea')||q('.editor-sidebar button.primary'))throw Error('局部修图残留提交控件');
 })()`);
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,200));await win.webContents.executeJavaScript(`if(document.documentElement.scrollWidth>innerWidth)throw Error('P图横向溢出')`);await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-polish-local-preview.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);for(const [label,name] of [['基础调整','adjust'],['图生图','reference'],['文生图','generate']]){await win.webContents.executeJavaScript(`(()=>{[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click();window.scrollTo(0,0);})()`);await new Promise(r=>setTimeout(r,300));await win.webContents.executeJavaScript(`if(document.documentElement.scrollWidth>innerWidth)throw Error('图像横向溢出')`);await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-polish-'+name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}}
 console.log('PAPERBOAT_IMAGE_POLISH_OK');
}

/** 在隔离任务上验证整栏收起、逐条确认删除、持久隐藏及短片名称。 */
async function verifyRecordControls(win:BrowserWindow){
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('记录操作超时 '+document.querySelector('main')?.innerText.slice(-500));};
 b('文生图').click();await wait(()=>b('全部收起'));b('全部收起').click();await wait(()=>[...document.querySelectorAll('.generation-record')].every(r=>r.classList.contains('is-folded')));if(!q('.generation-records').checkVisibility()||[...document.querySelectorAll('.record-row-body')].some(r=>r.checkVisibility()))throw Error('逐条收起失败或隐藏整栏');b('展开记录').click();await wait(()=>document.querySelectorAll('.generation-record:not(.is-folded)').length===1);b('全部展开').click();await wait(()=>!q('.generation-record.is-folded'));
 const rows=await invoke('jobs.list',{kind:'image'}),job=rows.find(j=>j.state==='ready'&&j.assetId),assets=await invoke('assets.list',{}),asset=assets.find(a=>a.id===job.assetId),expected=Array.from(job.quote.params.prompt.replace(/\\s+/gu,' ').trim()).slice(0,40).join('');if(!asset.name.startsWith(expected))throw Error('图片未按描述命名');
 document.querySelectorAll('nav button')[3].click();await wait(()=>document.querySelector('h1')?.textContent==='短片'&&q('.mode-selector select'));const mode=q('.mode-selector select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(mode,'image_to_video');mode.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>q('.reference-input'));b('从生成记录选图').click();await wait(()=>q('.reference-picker img'));if(![...document.querySelectorAll('.reference-picker button')].some(x=>x.textContent.includes(asset.name)))throw Error('短片选图名称不符');b('关闭').click();
 document.querySelectorAll('nav button')[2].click();await wait(()=>b('查看全部'));b('查看全部').click();await wait(()=>q('dialog [data-job="'+job.id+'"] summary'));q('dialog [data-job="'+job.id+'"] summary').click();[...q('dialog [data-job="'+job.id+'"] .record-more').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='删除记录').click();await wait(()=>b('确认删除'));b('取消').click();await wait(()=>!b('确认删除'));if(!(await invoke('jobs.list',{kind:'image'})).some(j=>j.id===job.id))throw Error('取消仍删除');
 q('dialog [data-job="'+job.id+'"] summary').click();[...q('dialog [data-job="'+job.id+'"] .record-more').querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='删除记录').click();await wait(()=>b('确认删除'));b('确认删除').click();await wait(async()=>!(await invoke('jobs.list',{kind:'image'})).some(j=>j.id===job.id));await wait(()=>!b('确认删除'));if((await invoke('assets.list',{})).some(a=>a.id===asset.id))throw Error('删后仍进入素材选项');await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>image.naturalWidth?resolve(true):reject(Error('删除记录破坏原图引用'));image.onerror=()=>reject(Error('删除记录破坏原图引用'));image.src='/local/'+asset.id;});if(!(await invoke('usage.list',{})).some(u=>u.id===job.id))throw Error('删除记录破坏账本');b('关闭').click();
 })()`);
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await new Promise(r=>setTimeout(r,200));await win.webContents.executeJavaScript(`window.scrollTo(0,0)`);await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-records.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());await win.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='全部收起').click()`);await new Promise(r=>setTimeout(r,150));await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-records-collapsed.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());await win.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='全部展开').click()`);}
 console.log('PAPERBOAT_RECORD_CONTROLS_OK');
}

/** 紧凑图生图实际选入记录素材、提交并就地修正历史画幅，捕获首屏与窄屏。 */
async function verifyReferenceLayout(win:BrowserWindow){
 const root=process.env.PAPERBOAT_SMOKE_DATA!,db=await openStore(root);const original=JSON.parse(await readFile('out/reference-layout-20261129/lighthouse-reference.json','utf8')) as Asset;const image=await readFile('out/reference-layout-20261129/lighthouse-reference.webp');const id=crypto.randomUUID();fixtureCatalog.models.find(m=>m.modelId==='fixture-image')!.capabilities.aspects=['1:1'];
 for(let i=0;i<3;i++){const key=i===0?id:crypto.randomUUID(),at=new Date(Date.now()-i*1000).toISOString(),internal=join('media',key,'original.webp');await mkdir(join(root,'media',key),{recursive:true});await writeFile(join(root,internal),image);db.insert('assets',key,{...original,id:key,name:'灯塔与海岸 '+(i+1),origin:'Mock',internal,created:at});db.insert('jobs',key,{id:key,at,updated:at,state:'ready',assetId:key,origin:'Mock',quote:{id:key,draftId:crypto.randomUUID(),mode:'Mock',revision:fixtureCatalog.revision,modelId:'fixture-image',label:'离线验证模型',credits:600,expires:Date.now()+60000,hash:'fixture',params:{kind:'image',mode:'text_to_image',resolution:'1K',aspect:'16:9',references:[],prompt:'灯塔与海岸，日光下的白色塔身 '+(i+1),motion:'',seconds:5}}} satisfies Job);}
 db.close();
 if(process.env.PAPERBOAT_QA_EMPTY_STATES){await verifyImageEmptyStates(win);return;}
 await win.webContents.executeJavaScript(`(async()=>{
 const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('紧凑图生图超时 '+document.querySelector('main')?.innerText.slice(-700));},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
 await invoke('settings.set',{theme:'sea',defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,100));document.querySelectorAll('nav button')[2].click();await wait(()=>b('图生图'));b('图生图').click();await wait(()=>q('.reference-input'));const d=await invoke('drafts.get',{kind:'image'});await invoke('drafts.save',{id:d.id,params:{...d.params,prompt:'当前修改要求必须保留',references:[],mode:'image_to_image',aspect:'1:1',resolution:'1K'}});document.querySelectorAll('nav button')[5].click();await new Promise(r=>setTimeout(r,100));document.querySelectorAll('nav button')[2].click();await wait(()=>q('.studio textarea')?.value==='当前修改要求必须保留');await wait(()=>q('[data-job="${id}"]'));q('[data-job="${id}"] [aria-label="用作参考图"]').click();await wait(()=>q('.reference-input .mini'));if(q('.studio textarea').value!=='当前修改要求必须保留')throw Error('选参考图覆盖描述');const selected=(await invoke('drafts.get',{kind:'image'})).params.references;await wait(()=>q('.reference-input .mini').src.includes(selected[0]));set(q('.studio textarea'),'保留灯塔，把白天改成雨夜');await wait(()=>b('润色描述')&&!b('润色描述').disabled);b('润色描述').click();await wait(()=>b('使用建议'));if(q('.studio textarea').value!=='保留灯塔，把白天改成雨夜')throw Error('润色提前修改原文');b('使用建议').click();await wait(()=>!b('使用建议'));set(q('.studio textarea'),'保留灯塔，把白天改成雨夜');await wait(()=>!b('生成图片').disabled);b('生成图片').click();await wait(()=>b('确认提交'));b('确认提交').click();await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.state==='ready'&&j.quote.params.prompt==='保留灯塔，把白天改成雨夜'));
 b('查看全部').click();await wait(()=>q('dialog [data-job="${id}"] [aria-label="复用参数"]'));q('dialog [data-job="${id}"] [aria-label="复用参数"]').click();await wait(()=>q('.reference-input')?.textContent.includes('添加至少 1 张参考图'));await wait(()=>q('.generation-size')?.textContent.includes('当前模型不支持 16:9'));if(q('.reference-input .mini')||q('.media-default-model'))throw Error('复用自动加输出或多余设置');const aspect=q('.generation-size select');if([...aspect.options].some(o=>o.value==='16:9'))throw Error('不支持画幅仍在选项');set(aspect,'1:1');await wait(()=>!q('.generation-size .field-error'));q('[data-job="${id}"] [aria-label="用作参考图"]').click();await wait(()=>q('.reference-input .mini'));set(q('.studio textarea'),'保留灯塔，把白天改成雨夜');await wait(()=>!b('生成图片').disabled);
 })()`);
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);await win.webContents.executeJavaScript('window.scrollTo(0,0)');await new Promise(r=>setTimeout(r,300));await win.webContents.executeJavaScript(`(()=>{if(document.documentElement.scrollWidth>innerWidth)throw Error('横向溢出');if(innerWidth>1000){const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='生成图片');if(button.getBoundingClientRect().bottom>innerHeight)throw Error('生成按钮不在首屏');const rows=[...document.querySelectorAll('.compact-record')].slice(0,3);if(rows.length<3||rows.some(r=>r.getBoundingClientRect().bottom>innerHeight))throw Error('首屏不足三条记录');}})()`);await writeFile(join(process.env.PAPERBOAT_QA_SCREENSHOTS!,width+'-reference-layout.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 await win.webContents.executeJavaScript(`(async()=>{const b=t=>[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')===t||x.textContent===t),wait=async f=>{for(let i=0;i<100;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('清空参数超时');};b('清空参数').click();await wait(()=>document.querySelector('.studio textarea').value===''&&!document.querySelector('.reference-input .mini'));const r=await window.zhizhou.invoke('drafts.get',{kind:'image'});if(r.data.params.mode!=='image_to_image'||r.data.params.references.length||r.data.params.prompt||r.data.params.aspect!=='1:1')throw Error('清空图生图参数失败');b('文生图').click();await wait(()=>document.querySelector('.description-field textarea'));b('清空参数').click();await wait(()=>document.querySelector('.studio textarea').value==='');})()`);
 console.log('PAPERBOAT_REFERENCE_LAYOUT_OK');
}

/** 四个图像状态在真实窗口中验收并截图，使用隔离图片和模型能力。 */
async function verifyImageEmptyStates(win:BrowserWindow){
 const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!;
 /** 各步骤等待实际渲染和保存完成，避免旧页面命中。 */
 async function run(code:string){await win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<120;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('四状态超时 '+document.querySelector('main')?.innerText.slice(-800));},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));};${code}})()`);}
 /** 捕获前检查横向边界，页面滚动保持在顶部。 */
 async function capture(name:string){await run(`window.scrollTo(0,0);await new Promise(r=>setTimeout(r,200));if(document.documentElement.scrollWidth>innerWidth)throw Error('横向溢出');for(const b of document.querySelectorAll('.description-heading button,.editor-empty-content button,.editor-mode-tabs button')){if(!b.checkVisibility())continue;const r=b.getBoundingClientRect();if(r.right>innerWidth||r.left<0)throw Error('按钮挤出窗口');}`);await writeFile(join(folder,name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}
 for(const width of [1440,800]){
 win.setContentSize(width,width===800?620:900);
 await run(`await invoke('settings.set',{onboarded:true,theme:'sea',defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});const d=await invoke('drafts.get',{kind:'image'});await invoke('drafts.save',{id:d.id,params:{kind:'image',mode:'text_to_image',resolution:'1K',aspect:'1:1',references:[],prompt:'',motion:'',seconds:5}});`);
 await new Promise<void>(resolve=>{win.webContents.once('did-finish-load',()=>resolve());win.webContents.reload();});
 await run(`await wait(()=>q('nav button'));document.querySelectorAll('nav button')[2].click();await wait(()=>q('.studio textarea'));await wait(()=>q('.generation-blocker')?.textContent==='输入画面描述后即可生成');if(!b('生成图片').disabled||b('清空描述'))throw Error('空描述状态错误');const label=q('.description-title').getBoundingClientRect(),polish=b('润色描述').getBoundingClientRect();if(Math.abs(label.top-polish.top)>8)throw Error('润色未对齐标题');const row=q('.generation-record[data-job]'),actions=[...row.querySelectorAll('.record-inline-actions>button')];if(actions.slice(0,4).map(x=>x.getAttribute('aria-label')).join(',')!=='用作参考图,复用参数,去 P 图,删除记录'||actions.slice(0,4).some(x=>x.title!==x.getAttribute('aria-label')||x.textContent.trim()))throw Error('四图标顺序或提示错误');`);
 await capture(width+'-text-empty');
 await run(`b('图生图').click();await wait(()=>q('.reference-input')?.textContent.includes('添加至少 1 张参考图'));if(b('清空参考图'))throw Error('零参考图仍有清空');set(q('#media-prompt'),'保留灯塔，把白天改成雨夜');await wait(()=>b('清空描述'));if(b('清空描述').title!=='清空描述')throw Error('清空缺少悬停说明');const row=q('.generation-record');row.querySelector('[aria-label="用作参考图"]').click();await wait(()=>q('.reference-input .mini'));if(q('#media-prompt').value!=='保留灯塔，把白天改成雨夜')throw Error('加入参考图覆盖描述');await wait(()=>!b('生成图片').disabled);if(!b('清空参考图'))throw Error('有参考图缺清空');`);
 await capture(width+'-reference-added');
 if(width===1440&&process.env.PAPERBOAT_QA_COPY_IMAGE)await verifyImageCopy(win);
 await run(`b('P图').click();await wait(()=>q('.image-editor-empty'));if(!q('.image-editor-empty').textContent.includes('打开一张图片开始编辑')||q('.editor-sidebar')||q('.editor-tools')||b('另存调整结果'))throw Error('P图空态残留工具');`);
 await capture(width+'-editor-empty');
 await run(`q('.image-editor-empty button:not(.primary)').click();await wait(()=>q('.reference-picker button'));q('.reference-picker button').click();await wait(()=>q('.editor-sidebar')&&q('.image-pixel-stage img')?.naturalWidth);if(q('.editor-mode-tabs button[aria-pressed="true"]').textContent!=='基础调整')throw Error('首次打开未默认调整');const tabs=[...document.querySelectorAll('.editor-mode-tabs button')].map(b=>b.getBoundingClientRect());if(Math.abs(tabs[0].top-tabs[1].top)>2)throw Error('工具标签未并排');`);
 await capture(width+'-editor-opened');
 if(width===1440){const previous=dialog.showSaveDialog;dialog.showSaveDialog=(async()=>({canceled:true,filePath:''})) as typeof dialog.showSaveDialog;try{await run(`const before=await invoke('assets.list',{}),sourceId=q('.image-pixel-stage img').src.split('/').pop(),original=before.find(a=>a.id===sourceId),sliders=[...document.querySelectorAll('.editor-sidebar input[type=range]')];await wait(()=>q('.crop-overlay'));const overlay=q('.crop-overlay'),box=overlay.getBoundingClientRect(),pointer=(target,type,x,y)=>target.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,clientX:box.x+box.width*x,clientY:box.y+box.height*y}));pointer(q('.crop-se'),'pointerdown',1,1);pointer(overlay,'pointermove',.5,.5);pointer(overlay,'pointerup',.5,.5);set(sliders[0],'120');b('旋转 90° · 当前 0°').click();q('[role=switch]').click();await wait(()=>q('[role=switch]').checked&&q('.adjust-preview').width===q('.image-pixel-stage img').naturalWidth);b('另存调整结果').click();await wait(async()=> (await invoke('assets.list',{})).length>before.length);const after=await invoke('assets.list',{}),saved=after.find(a=>!before.some(x=>x.id===a.id));if(!after.some(a=>a.id===original.id&&a.sha256===original.sha256)||saved.width!==Math.round(original.height*.5)||saved.height!==Math.round(original.width*.5))throw Error('另存未使用实际参数或原图改变');await wait(()=>!b('另存调整结果').disabled);b('重置').click();`);}finally{dialog.showSaveDialog=previous;}}

 await run(`b('局部修图').click();await wait(()=>q('.editor-sidebar [aria-label="局部修改描述"]'));if(!b('生成新图'))throw Error('局部修图缺少生成入口');b('基础调整').click();`);
 }
 await run(`b('图生图').click();await wait(()=>q('.reference-input'));const row=q('.generation-record[data-job]'),id=row.dataset.job,job=(await invoke('jobs.list',{kind:'image'})).find(j=>j.id===id);row.querySelector('[aria-label="复用参数"]').click();await wait(()=>q('.generation-size .field-error'));if(q('.reference-input .mini')||!q('.reference-input').textContent.includes('添加至少 1 张参考图'))throw Error('复用错误地加入输出图');const aspect=q('.generation-size select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(aspect,'1:1');aspect.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>!q('.generation-size .field-error'));q('[data-job="'+id+'"] [aria-label="用作参考图"]').click();await wait(()=>q('.reference-input .mini'));set(q('#media-prompt'),'保留灯塔，把白天改成雨夜');await wait(()=>!b('生成图片').disabled);b('生成图片').click();await wait(()=>b('确认提交'));b('确认提交').click();await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.state==='ready'&&j.quote.params.prompt==='保留灯塔，把白天改成雨夜'));b('查看全部').click();await wait(()=>q('dialog [data-job="'+id+'"]'));q('dialog [data-job="'+id+'"] [aria-label="去 P 图"]').click();await wait(()=>q('.image-pixel-stage img')?.src.includes(job.assetId));if(q('.editor-sidebar button[aria-pressed="true"]').textContent!=='基础调整')throw Error('记录进入P图未默认基础调整');b('图生图').click();b('查看全部').click();await wait(()=>q('dialog [data-job="'+id+'"]'));q('dialog [data-job="'+id+'"] [aria-label="删除记录"]').click();await wait(()=>b('确认删除'));b('取消').click();await wait(()=>!b('确认删除'));if(!(await invoke('jobs.list',{kind:'image'})).some(j=>j.id===id))throw Error('取消删除失败');q('dialog [data-job="'+id+'"] [aria-label="删除记录"]').click();await wait(()=>b('确认删除'));b('确认删除').click();await wait(async()=>!(await invoke('jobs.list',{kind:'image'})).some(j=>j.id===id));`);
 console.log('PAPERBOAT_IMAGE_EMPTY_STATES_OK');
}

/** 真实右键事件触发原生菜单，执行复制并验证PNG剪贴板，随后恢复原剪贴板内容。 */
async function verifyImageCopy(win:BrowserWindow){
 const snapshot=await Promise.all((await clipboard.read()).map(async item=>new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
 const build=Menu.buildFromTemplate;let click:(()=>void)|undefined;
 Menu.buildFromTemplate=((items:Parameters<typeof Menu.buildFromTemplate>[0])=>{const copy=items.find(item=>item.label==='复制图片');if(copy){click=()=>{(copy.click as (()=>void))();};return {popup(){}} as Electron.Menu;}return build(items);}) as typeof Menu.buildFromTemplate;
 try{const point=await win.webContents.executeJavaScript(`(()=>{const image=document.querySelector('.reference-input .mini');const r=image.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);win.show();win.focus();win.webContents.sendInputEvent({type:'mouseDown',button:'right',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'right',clickCount:1,...point});for(let i=0;i<80&&!click;i++)await new Promise(r=>setTimeout(r,25));if(!click)throw Error('图片右键未提供复制菜单');click();let png:Blob|undefined;for(let i=0;i<80;i++){const items=await clipboard.read(),item=items.find(item=>item.types.includes('image/png'));if(item){png=await item.getType('image/png');if(png.size)break;}await new Promise(r=>setTimeout(r,25));}if(!png?.size)throw Error('图片未复制到剪贴板');const bytes=Buffer.from(await png.arrayBuffer());if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('剪贴板不是有效PNG');console.log('PAPERBOAT_IMAGE_COPY_OK',bytes.length);}finally{Menu.buildFromTemplate=build;await clipboard.write(snapshot);}
}

/** 方横竖、长描述、小窗口、焦点和四个预览动作使用实际Electron/IPC验收。 */
async function verifyImagePreview(win:BrowserWindow){
 const root=process.env.PAPERBOAT_SMOKE_DATA!,folder=process.env.PAPERBOAT_QA_SCREENSHOTS!,db=await openStore(root),original=await readFile('out/download-copy-20261129/recovered-node.bin'),square=nativeImage.createFromBuffer(original),size=square.getSize(),landscape=process.env.PAPERBOAT_QA_LANDSCAPE?nativeImage.createFromBuffer(await readFile(process.env.PAPERBOAT_QA_LANDSCAPE)):square.crop({x:0,y:0,width:size.width,height:Math.floor(size.height*9/16)}),ids:string[]=[];const description='孙悟空身穿金甲，手持金箍棒；林黛玉身着古装，海云与桃花环绕。\n'.repeat(100);
 for(const [i,image] of [square,landscape,square.crop({x:0,y:0,width:Math.floor(size.width*.6),height:size.height})].entries()){const id=crypto.randomUUID(),data=i===0?original:image.toPNG(),dimensions=image.getSize(),internal=join('media',id,'original.png');ids.push(id);await mkdir(join(root,'media',id),{recursive:true});await writeFile(join(root,internal),data);db.insert('assets',id,{id,kind:'image',origin:'Mock',name:'预览测试 '+i,mime:'image/png',bytes:data.length,sha256:'fixture',created:new Date(Date.now()-i*1000).toISOString(),internal,...dimensions});db.insert('jobs',id,{id,assetId:id,at:new Date(Date.now()-i*1000).toISOString(),updated:new Date().toISOString(),state:'ready',origin:'Mock',quote:{id,draftId:crypto.randomUUID(),mode:'Mock',revision:fixtureCatalog.revision,modelId:'fixture-image',label:'离线模型',credits:600,expires:Date.now()+60000,hash:'fixture',params:{kind:'image',mode:'text_to_image',resolution:'1K',aspect:'1:1',references:[],prompt:description,motion:'',seconds:5}}} satisfies Job);}db.close();
 /** 在真实DOM状态满足后继续操作，所有素材和草稿均在隔离路径。 */
 async function run(code:string){return win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...(document.querySelector('.image-preview-modal')??document).querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<120;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('预览验收超时 '+${JSON.stringify(code.slice(0,180))}+' UI: '+document.querySelector('main')?.innerText.slice(-700));};${code}})()`);}
 await run(`await invoke('settings.set',{onboarded:true,theme:'sea',defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});const d=await invoke('drafts.get',{kind:'image'});await invoke('drafts.save',{id:d.id,params:{...d.params,mode:'image_to_image',prompt:'目标图生图描述',aspect:'1:1',resolution:'1K',references:[]}});document.querySelectorAll('nav button')[2].click();await wait(()=>q('.generation-record'));`);
 /** 图片加载后捕获，验证固定标题与操作区没有被详情挤走。 */
 async function open(id:string){await run(`q('[data-job="${id}"] .record-thumbnail').click();await wait(()=>q('.image-preview-modal img')?.naturalWidth);if(q('.image-preview-modal h2').textContent!=='图片预览'||q('.preview-details-view'))throw Error('标题或默认详情错误');if(q('.image-preview-modal img').src.split('/').pop()!=='${id}')throw Error('预览图片错位');`);}
 /** 记录contain后实际可见图片尺寸，用于同一素材和窗口的新旧布局比较。 */
 async function imageMetrics(){return run(`const img=q('.result-preview'),r=img.getBoundingClientRect(),scale=Math.min(r.width/img.naturalWidth,r.height/img.naturalHeight);return {width:img.naturalWidth*scale,height:img.naturalHeight*scale,viewport:[innerWidth,innerHeight]};`);}
 if(process.env.PAPERBOAT_QA_BASELINE){win.setContentSize(1440,900);await open(ids[0]);await writeFile(join(folder,'baseline-square.json'),JSON.stringify(await imageMetrics()));return;}
 if(process.env.PAPERBOAT_QA_EDITOR_WORKFLOW){await verifyEditorWorkflow(win,ids[1],ids[0],root,folder);return;}
 if(process.env.PAPERBOAT_QA_CROP){await verifyCropEditor(win,ids[1],root,folder);return;}
 /** 整体边框盒必须严格占内容视口的一半，逐项检查按钮和图片剩余空间。 */
 async function bounds(){await run(`const modal=q('.image-preview-modal').getBoundingClientRect(),footer=q('.preview-sidebar').getBoundingClientRect(),close=q('.image-preview-modal [aria-label="关闭"]').getBoundingClientRect(),stage=q('.preview-image-stage').getBoundingClientRect();if(Math.abs(modal.width-innerWidth/2)>1||Math.abs(modal.height-innerHeight/2)>1||Math.abs(modal.x-innerWidth/4)>1||Math.abs(modal.y-innerHeight/4)>1)throw Error('预览未居中或整体尺寸不是50% '+JSON.stringify({modal:modal.toJSON(),width:innerWidth,height:innerHeight}));if(modal.left<0||modal.right>innerWidth||modal.top<0||modal.bottom>innerHeight+1||footer.bottom>modal.bottom||close.right>modal.right||stage.height<=0)throw Error('预览操作区溢出或图片无剩余空间');for(const b of q('.preview-footer-actions').querySelectorAll('button')){const r=b.getBoundingClientRect();if(r.right>modal.right||r.left<modal.left||r.bottom>modal.bottom)throw Error('底部按钮溢出');}if(getComputedStyle(q('.image-preview-modal img')).objectFit!=='contain')throw Error('图片被裁切');const labels=[...q('.preview-footer-actions').querySelectorAll('button')].map(b=>b.textContent);if(labels.join(',')!=='保存图片,去 P 图,用作参考图,用作短片参考')throw Error('底部动作顺序错误');`);}
 // 逐项比较开关前后几何位置，并用原生Esc验证两级关闭及焦点。
 win.setMinimumSize(420,400);
 for(const width of [1440,800,560]){win.setContentSize(width,width===1440?900:620);for(const [i,name] of ['square','landscape','portrait'].entries()){
  await open(ids[i]);await bounds();if(width===1440&&i===0){const current=await imageMetrics(),baseline=JSON.parse(await readFile(join(folder,'baseline-square.json'),'utf8').catch(()=> 'null'));if(baseline&&Math.abs(current.width-baseline.width)>1)throw Error('方图原有展示大小改变');console.log('SQUARE_SIZE_COMPARISON',JSON.stringify({before:baseline,after:current}));await writeFile(join(folder,'square-comparison.json'),JSON.stringify({before:baseline,after:current}));}if(width===1440&&i===1){const current=await imageMetrics();if(current.width<=406)throw Error('横图未比旧406px明显变宽');console.log('LANDSCAPE_SIZE',JSON.stringify(current));await writeFile(join(folder,'landscape-size.json'),JSON.stringify(current));}await new Promise(r=>setTimeout(r,150));await writeFile(join(folder,width+'-preview-'+name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());
  if(i<2){await run(`const wide=q('.image-preview-modal').classList.contains('preview-wide');if(wide!==(q('.result-preview').naturalWidth/q('.result-preview').naturalHeight>=1.5))throw Error('未按原图比例选择布局');const geometry=()=>['.image-preview-modal','.preview-image-stage','.result-preview','.preview-sidebar','.image-preview-modal [aria-label=关闭]',...Array.from({length:4},(_,i)=>'.preview-footer-actions button:nth-child('+(i+1)+')')].map(s=>{const r=q(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height];});const original=JSON.stringify(geometry());for(let i=0;i<3;i++){b('生成详情').click();await wait(()=>q('.preview-details-view'));if(JSON.stringify(geometry())!==original)throw Error('详情视图导致布局跳动');if(getComputedStyle(q('.result-preview')).visibility!==(wide?'hidden':'visible')||[...q('.preview-footer-actions').querySelectorAll('button')].some(b=>b.disabled))throw Error('详情遮挡图片或四操作不可用');(b('返回图片')??b('生成详情')).click();await wait(()=>!q('.preview-details-view'));if(JSON.stringify(geometry())!==original)throw Error('收起详情导致布局跳动');}b('生成详情').click();await wait(()=>q('.preview-details-view'));b('复制描述').click();await wait(()=>b('已复制'));if((await invoke('clipboard.read',{}))!==${JSON.stringify(description)})throw Error('完整描述未复制');if(q('.preview-details-view').scrollHeight<=q('.preview-details-view').clientHeight)throw Error('长描述未内部滚动');const detail=q('.preview-details-view').getBoundingClientRect(),sidebar=q('.preview-sidebar').getBoundingClientRect(),stage=q('.preview-image-stage').getBoundingClientRect();if(detail.height<50)throw Error('详情空间不足');if(wide){if(detail.x!==stage.x||detail.y!==stage.y||detail.width!==stage.width||detail.height!==stage.height||!b('返回图片'))throw Error('横图详情未使用中间区域');}else if(detail.left<sidebar.left||detail.right>sidebar.right+1||detail.top<sidebar.top||detail.bottom>sidebar.bottom+1||!(detail.left>=stage.right||detail.top>=stage.bottom))throw Error('详情溢出右栏或遮挡图片');`);await bounds();await writeFile(join(folder,width+'-preview-'+name+'-details.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());
   win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await run(`await wait(()=>!q('.preview-details-view')&&document.activeElement===b('生成详情'));if(!q('.image-preview-modal'))throw Error('第一次Esc误关预览');`);
  }
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await run(`await wait(()=>!q('.image-preview-modal'));if(document.activeElement!==q('[data-job="${ids[i]}"] .record-thumbnail'))throw Error('Esc关闭后焦点未回缩略图');`);
 }}
 // 弹窗保持打开时改变内容窗口，尺寸和居中必须同步更新。
 await open(ids[0]);for(const [width,height] of [[1440,900],[800,620]]){win.setContentSize(width,height);await new Promise(r=>setTimeout(r,100));await bounds();}await run(`b('关闭').click();await wait(()=>!q('.image-preview-modal'));`);
 // 保存仅导出原始资产；原生文件选择器在隔离验收中指向独立输出文件。
 const choose=dialog.showSaveDialog,exportPath=join(folder,'saved-original-'+crypto.randomUUID()+'.png');dialog.showSaveDialog=(async()=>({canceled:false,filePath:exportPath})) as typeof dialog.showSaveDialog;
 try{await open(ids[0]);await run(`b('生成详情').click();await wait(()=>q('.preview-details-view'));b('保存图片').click();await wait(()=>!b('保存图片').disabled);`);let exported:Buffer|undefined;for(let i=0;i<100;i++){try{exported=await readFile(exportPath);if(exported.equals(original))break;}catch{}await new Promise(r=>setTimeout(r,25));}if(!exported?.equals(original))throw Error('保存不是原始文件');await run(`await wait(()=>!b('去 P 图').disabled);b('去 P 图').click();await wait(()=>q('.image-pixel-stage img')?.src.includes('${ids[0]}'));b('图生图').click();await wait(()=>q('.generation-record'));`);}finally{dialog.showSaveDialog=choose;}
 await open(ids[1]);await run(`b('生成详情').click();await wait(()=>q('.preview-details-view'));b('用作参考图').click();await wait(()=>!q('.image-preview-modal')&&q('.reference-input .mini'));if(!q('.reference-input .mini').src.includes('${ids[1]}')||q('#media-prompt').value!=='目标图生图描述')throw Error('参考跳转丢失描述或图片');`);
 await run(`const v=await invoke('drafts.get',{kind:'video'});await invoke('drafts.save',{id:v.id,params:{...v.params,prompt:'短片已有描述',motion:'镜头缓慢推进',references:['${ids[0]}','${ids[1]}'],mode:'image_to_video'}});`);
 await open(ids[2]);await run(`b('生成详情').click();await wait(()=>q('.preview-details-view'));b('用作短片参考').click();await wait(()=>q('.preview-detail-slot [role=alert]')?.textContent.includes('上限'));const v=await invoke('drafts.get',{kind:'video'});await invoke('drafts.save',{id:v.id,params:{...v.params,references:[]}});b('用作短片参考').click();await wait(()=>q('h1')?.textContent==='短片'&&q('.reference-input .mini'));const current=await invoke('drafts.get',{kind:'video'});if(current.params.prompt!=='短片已有描述'||current.params.motion!=='镜头缓慢推进'||current.params.references[0]!=='${ids[2]}')throw Error('短片跳转覆盖草稿或图片错误');`);
 console.log('PAPERBOAT_IMAGE_PREVIEW_OK');
}

/** 使用真实鼠标移动裁剪框，验证非中心导出像素、对比、旋转、取消与重置。 */
async function verifyCropEditor(win:BrowserWindow,id:string,root:string,folder:string){
 /** 在隔离Electron中等待真实渲染和IPC返回。 */
 async function run(code:string){return win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...(q('.image-preview-modal')??document).querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,25));}throw Error('裁剪验收超时 '+${JSON.stringify(code.slice(0,120))});},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};${code}})()`);}
 win.setContentSize(1440,900);win.show();win.focus();await run(`q('[data-job="${id}"] .record-thumbnail').click();await wait(()=>q('.image-preview-modal img')?.naturalWidth);b('去 P 图').click();await wait(()=>q('.adjust-preview')?.width>1);if(document.querySelectorAll('.editor-sidebar input[type=range]').length!==3||b('裁剪图片')||b('确认裁剪'))throw Error('裁剪仍需进入或确认');if(q('.crop-overlay'))throw Error('默认仍显示裁剪网格');b('裁剪').click();await wait(()=>q('.crop-overlay'));`);
 if(process.env.PAPERBOAT_QA_SELECTION){await verifySelectionBrush(win,folder);return;}
 /** 坐标来自实际显示框；通过原生鼠标事件验证指针捕获而非直接修改状态。 */
 async function drag(selector:string,dx:number,dy:number){const p=await run(`const overlay=q('.crop-overlay').getBoundingClientRect(),r=q('${selector}').getBoundingClientRect();return {x:Math.round(Math.max(overlay.x+2,Math.min(overlay.right-2,r.x+r.width/2))),y:Math.round(Math.max(overlay.y+2,Math.min(overlay.bottom-2,r.y+r.height/2))),dx:Math.round(overlay.width*${dx}),dy:Math.round(overlay.height*${dy})};`);win.webContents.sendInputEvent({type:'mouseMove',x:p.x,y:p.y});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x:p.x,y:p.y});for(let i=1;i<=8;i++){win.webContents.sendInputEvent({type:'mouseMove',button:'left',modifiers:['leftbuttondown'],x:p.x+Math.round(p.dx*i/8),y:p.y+Math.round(p.dy*i/8)});await new Promise(r=>setTimeout(r,12));}win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:p.x+p.dx,y:p.y+p.dy});await new Promise(r=>setTimeout(r,60));}
 await new Promise(r=>setTimeout(r,180));await drag('.crop-se',-.4,-.35);await drag('.crop-selection',.25,.1);
 await writeFile(join(folder,'crop-drag-diagnostic.png'),(await win.webContents.capturePage()).toPNG());
 const selected=await run(`const el=q('.crop-selection'),image=q('.image-pixel-stage img'),w=image.naturalWidth,h=image.naturalHeight,x=parseFloat(el.style.left)/100,y=parseFloat(el.style.top)/100,rw=parseFloat(el.style.width)/100,rh=parseFloat(el.style.height)/100;if(x<.2||y<.05)throw Error('真实拖动没有移动非中心选区');return {x:Math.round(x*w),y:Math.round(y*h),width:Math.round((x+rw)*w)-Math.round(x*w),height:Math.round((y+rh)*h)-Math.round(y*h)};`);
 await writeFile(join(folder,'1440-crop-selection.png'),(await win.webContents.capturePage()).toPNG());await run(`b('应用').click();await wait(()=>!q('.crop-overlay'));if(b('另存调整结果').disabled)throw Error('应用裁剪后不能另存');q('[role=switch]').click();await wait(()=>!q('.crop-overlay')&&q('.adjust-preview').width===q('.image-pixel-stage img').naturalWidth);`);
 const original=await readFile(join(root,'media',id,'original.png')),source=nativeImage.createFromBuffer(original),choose=dialog.showSaveDialog,exportPath=join(folder,'crop-export-'+crypto.randomUUID()+'.png');dialog.showSaveDialog=(async()=>({canceled:false,filePath:exportPath})) as typeof dialog.showSaveDialog;
 try{const savedId=await run(`const before=await invoke('assets.list',{});b('另存调整结果').click();await wait(async()=> (await invoke('assets.list',{})).length>before.length);const saved=(await invoke('assets.list',{})).find(a=>!before.some(old=>old.id===a.id));if(saved.sourceId!=='${id}'||saved.width!==${selected.width}||saved.height!==${selected.height})throw Error('另存不是实际非中心裁剪');await wait(()=>!b('另存调整结果').disabled);return saved.id;`);let png:Buffer|undefined;for(let i=0;i<120;i++){try{png=await readFile(exportPath);if(!nativeImage.createFromBuffer(png).isEmpty())break;}catch{}await new Promise(r=>setTimeout(r,25));}if(!png)throw Error('裁剪未导出');const actual=nativeImage.createFromBuffer(png),expected=source.crop(selected);if(!actual.toBitmap().equals(expected.toBitmap()))throw Error('导出像素与所选原图区域不一致');if(!(await readFile(join(root,'media',id,'original.png'))).equals(original))throw Error('原图文件改变');console.log('CROP_EXPORTED_PIXELS_OK',JSON.stringify({selected,savedId}));}finally{dialog.showSaveDialog=choose;}
 // 裁剪辅助面板移除后，从实际框体检查旋转尺寸，自由拖动与重置仍可用。
 await run(`q('[role=switch]').click();b('重置').click();await wait(()=>!q('.crop-overlay'));b('裁剪').click();await wait(()=>q('.crop-overlay'));`);win.setContentSize(800,620);await new Promise(r=>setTimeout(r,150));await writeFile(join(folder,'800-crop-selection.png'),(await win.webContents.capturePage()).toPNG());console.log('PAPERBOAT_CROP_EDITOR_OK');
}

/** 真实鼠标画套索及擦除笔迹，读取遮罩像素验证擦除范围、撤销与缩放。 */
async function verifySelectionBrush(win:BrowserWindow,folder:string){
 /** 脚本仅操作隔离窗口，读取实际画布反馈及像素。 */
 async function run(code:string){return win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t),canvas=()=>q('[aria-label="自由圈选画布"]'),alpha=(x,y)=>{const c=canvas();return c.getContext('2d').getImageData(Math.round(c.width*x),Math.round(c.height*y),1,1).data[3];},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};${code}})()`);}
 await run(`b('局部修图').click();`);await new Promise(r=>setTimeout(r,100));
 await run(`if(!b('圈选')||b('自由圈选 / 补选')||document.body.textContent.includes('自由圈选松手闭合'))throw Error('圈选标签或底部说明错误');`);
 /** 每次从DOM换算坐标，以验证缩放和滚动后的真实命中。 */
 let held=false;
 async function move(x:number,y:number){const p=await run(`const r=canvas().getBoundingClientRect();return {x:Math.round(r.x+r.width*${x}),y:Math.round(r.y+r.height*${y})};`);win.webContents.sendInputEvent({type:'mouseMove',...(held?{button:'left' as const,modifiers:['leftbuttondown']}:{}),...p});await new Promise(r=>setTimeout(r,20));return p;}
 /** 单笔拖动可在松手前检查实时反馈。 */
 async function stroke(points:number[][],during?:()=>Promise<void>){const p=await move(points[0][0],points[0][1]);win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p});held=true;await new Promise(r=>setTimeout(r,40));for(const [x,y] of points.slice(1))await move(x,y);if(during)await during();const end=await move(points[points.length-1][0],points[points.length-1][1]);win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...end});held=false;await new Promise(r=>setTimeout(r,60));}
 await stroke([[.2,.2],[.5,.16],[.8,.2],[.8,.7],[.5,.8],[.2,.7],[.2,.22]],async()=>{await run(`if(!q('.selection-feedback polyline')||!q('.selection-feedback line')||alpha(.5,.5)!==0)throw Error('圈选轮廓或未闭合反馈错误');`);await writeFile(join(folder,'1440-lasso-drawing.png'),(await win.webContents.capturePage()).toPNG());});
 await run(`if(alpha(.5,.5)!==255||alpha(.1,.1)!==0||q('.selection-feedback polyline'))throw Error('圈选没有闭合或越界');b('擦除').click();`);await new Promise(r=>setTimeout(r,180));
 await stroke([[.4,.5],[.45,.5],[.5,.5],[.55,.5],[.6,.5]]);await run(`if(alpha(.5,.5)!==0||alpha(.5,.6)!==255||q('.selection-feedback circle').getAttribute('r')!=='24')throw Error('擦除没有沿笔刷或光标大小错误 '+JSON.stringify({center:alpha(.5,.5),outside:alpha(.5,.6),radius:q('.selection-feedback circle')?.getAttribute('r')}));b('撤销').click();`);await new Promise(r=>setTimeout(r,60));await run(`if(alpha(.5,.5)!==255)throw Error('擦除撤销失败');`);
 await stroke([[.5,.5]]);await run(`if(alpha(.5,.5)!==0)throw Error('单击擦除失败');b('撤销').click();`);await new Promise(r=>setTimeout(r,60));
 await stroke([[.4,.5],[.5,.5]],async()=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await new Promise(r=>setTimeout(r,40));await run(`if(alpha(.5,.5)!==255)throw Error('Esc取消未恢复遮罩');`);});
 await run(`set(q('.editor-tools select'),'50');`);await new Promise(r=>setTimeout(r,80));await stroke([[.45,.5],[.5,.5],[.55,.5]]);await run(`if(alpha(.5,.5)!==0||alpha(.5,.6)!==255)throw Error('缩放后笔刷坐标错误');set(q('[aria-label="笔刷大小"]'),'100');`);await new Promise(r=>setTimeout(r,60));await move(.7,.5);await run(`if(q('.selection-feedback circle').getAttribute('r')!=='50')throw Error('笔刷大小未同步');`);
 await writeFile(join(folder,'1440-brush.png'),(await win.webContents.capturePage()).toPNG());win.setContentSize(800,620);await run(`set(q('.editor-tools select'),'100');`);await new Promise(r=>setTimeout(r,160));await run(`if(document.documentElement.scrollWidth>innerWidth)throw Error('窄窗横向溢出');`);await writeFile(join(folder,'800-brush.png'),(await win.webContents.capturePage()).toPNG());console.log('PAPERBOAT_SELECTION_BRUSH_OK');
 if(process.env.PAPERBOAT_QA_SELECTION_GENERATE){
  /** 断言使用真实IPC队列并等待隔离Mock结果；不访问付费服务。 */
  async function generateRun(code:string){return run(`const invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<180;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('圈选生成验收超时');};${code}`);}
  await generateRun(`await wait(()=>q('[aria-label="局部修改描述"]'));if(!b('生成新图').disabled)throw Error('空描述允许生成');set(q('[aria-label="局部修改描述"]'),'将选中区域改成一片花海，保持画面风格');`);
  await generateRun(`await wait(()=>!b('生成新图').disabled);b('生成新图').click();await wait(()=>q('.local-edit-mark')?.naturalWidth);const before=await invoke('jobs.list',{kind:'image'});if(before.some(j=>j.quote.params.mode==='inpaint'))throw Error('报价前已提交');const img=q('.local-edit-mark'),original=q('.image-pixel-stage img'),marked=document.createElement('canvas'),plain=document.createElement('canvas');marked.width=plain.width=original.naturalWidth;marked.height=plain.height=original.naturalHeight;marked.getContext('2d').drawImage(img,0,0);plain.getContext('2d').drawImage(original,0,0);const pixel=(c,x,y)=>Array.from(c.getContext('2d').getImageData(Math.round(c.width*x),Math.round(c.height*y),1,1).data);if(JSON.stringify(pixel(marked,.5,.5))!==JSON.stringify(pixel(plain,.5,.5))||JSON.stringify(pixel(marked,.1,.1))!==JSON.stringify(pixel(plain,.1,.1))||JSON.stringify(pixel(marked,.3,.4))===JSON.stringify(pixel(plain,.3,.4)))throw Error('定位图未保留擦除孔洞或选区错误');q('dialog [aria-label="关闭"]').click();`);
  await generateRun(`await wait(()=>!q('.local-edit-mark'));if((await invoke('jobs.list',{kind:'image'})).some(j=>j.quote.params.mode==='inpaint'))throw Error('取消报价提交了任务');b('基础调整').click();`);await new Promise(r=>setTimeout(r,60));await generateRun(`b('局部修图').click();`);await new Promise(r=>setTimeout(r,60));await generateRun(`if(q('[aria-label="局部修改描述"]').value!=='将选中区域改成一片花海，保持画面风格')throw Error('切换基础调整丢失描述');b('生成新图').click();await wait(()=>q('.local-edit-mark')?.naturalWidth);`);
  win.setContentSize(1440,900);await new Promise(r=>setTimeout(r,120));await writeFile(join(folder,'1440-local-edit-confirm.png'),(await win.webContents.capturePage()).toPNG());
  await generateRun(`b('确认提交').click();b('确认提交')?.click();await wait(async()=> (await invoke('jobs.list',{kind:'image'})).some(j=>j.quote.params.mode==='inpaint'&&j.state==='ready'));const edits=(await invoke('jobs.list',{kind:'image'})).filter(j=>j.quote.params.mode==='inpaint');if(edits.length!==1||edits[0].quote.params.prompt!=='将选中区域改成一片花海，保持画面风格'||edits[0].quote.params.references.length!==2)throw Error('提交描述/引用错误或重复提交');await wait(()=>q('.local-edit-records .record-thumbnail'));if(q('.editor-sidebar [aria-pressed="true"]').textContent!=='局部修图')throw Error('生成后离开P图');`);
  await writeFile(join(folder,'1440-local-edit-result.png'),(await win.webContents.capturePage()).toPNG());win.setContentSize(800,620);await new Promise(r=>setTimeout(r,150));await generateRun(`q('.editor-sidebar').scrollIntoView({block:'start'});if(document.documentElement.scrollWidth>innerWidth)throw Error('局部生成窄窗溢出');`);await writeFile(join(folder,'800-local-edit-form.png'),(await win.webContents.capturePage()).toPNG());
  // 全部擦掉时保留操作历史，但禁止生成空定位图。
  await generateRun(`const c=canvas();c.getContext('2d').clearRect(0,0,c.width,c.height);b('生成新图').click();await wait(()=>q('.local-edit-generation [role="alert"]')?.textContent.includes('请先圈选'));if(q('.local-edit-mark'))throw Error('空选区产生报价');`);
  console.log('PAPERBOAT_SELECTION_GENERATION_OK');
 }

}

/** 使用真实Electron和隔离Mock走通图像传入、视频生成、播放、导出及边界状态。 */
async function verifyVideoLayout(win:BrowserWindow){
 const folder=process.env.PAPERBOAT_QA_SCREENSHOTS!,root=process.env.PAPERBOAT_SMOKE_DATA!;await mkdir(folder,{recursive:true});win.show();win.focus();
 const db=await openStore(root),image=await fixtureMedia('image'),imageId=crypto.randomUUID(),otherId=crypto.randomUUID();
 for(const id of [imageId,otherId]){const internal=join('media',id,'original.webp');await mkdir(join(root,'media',id),{recursive:true});await writeFile(join(root,internal),image);db.insert('assets',id,{id,internal,kind:'image',origin:'local',mime:'image/webp',bytes:image.length,name:'灯塔参考图',sha256:'fixture',created:new Date().toISOString()} satisfies Asset);}
 /** 经IPC与原生DOM事件驱动业务，等待条件而不修改React内部状态。 */
 let stage=0;
 async function run(code:string){console.log('VIDEO_STAGE',++stage);return win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t||x.getAttribute('aria-label')===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<180;i++){const v=await f();if(v)return v;await new Promise(r=>setTimeout(r,30));}throw Error('短片验收超时 '+${JSON.stringify(code.slice(0,150))}+' '+q('main')?.innerText.slice(-500));},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},nav=i=>document.querySelectorAll('nav button')[i].click();${code}})()`);}
 const saveDialog=dialog.showSaveDialog,exportPath=join(folder,'saved-video.mp4');dialog.showSaveDialog=(async()=>({canceled:false,filePath:exportPath})) as typeof dialog.showSaveDialog;
 try{
 await run(`await invoke('settings.set',{onboarded:true,theme:'sea',defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});const d=await invoke('drafts.get',{kind:'video'});await invoke('drafts.save',{id:d.id,params:{...d.params,prompt:'海浪拍打礁石，镜头缓慢推向灯塔',mode:'text_to_video',motion:'',references:[]}});nav(5);await new Promise(r=>setTimeout(r,100));nav(2);await wait(()=>q('.record-thumbnail'));q('.record-thumbnail').click();await wait(()=>b('用作短片参考'));b('用作短片参考').click();await wait(()=>q('.video-workspace .mini'));if(!q('.mini').src.includes('${imageId}')&&!q('.mini').src.includes('${otherId}'))throw Error('传入图像错误');if(q('[role=tab][aria-selected=true]').textContent!=='图生视频'||q('#media-prompt').value!=='海浪拍打礁石，镜头缓慢推向灯塔')throw Error('未进入图生或描述丢失');window.qaReference=q('.mini').src.split('/').pop();if(q('.motion-field')||q('.task-history')||q('.description-title').textContent!=='视频描述')throw Error('旧控件仍存在');await wait(()=>!b('生成短片').disabled);b('生成短片').click();await wait(()=>b('确认提交'));if(!q('dialog').textContent.includes('图生视频'))throw Error('报价模式错误');b('确认提交').click();await wait(()=>q('.generation-record [role=status]'));await wait(async()=> (await invoke('jobs.list',{kind:'video'})).some(j=>j.state==='ready'));await wait(()=>q('.record-thumbnail video'));q('.record-thumbnail').click();const v=await wait(()=>q('dialog video')?.readyState>=1&&q('dialog video'));await v.play();await wait(()=>v.currentTime>0);v.pause();if(!v.src.includes((await invoke('jobs.list',{kind:'video'}))[0].assetId))throw Error('播放器不是当前记录');b('关闭').click();await wait(()=>!q('dialog'));b('保存视频').click();`);
 for(let i=0;i<100;i++){try{await readFile(exportPath);break;}catch{await new Promise(r=>setTimeout(r,30));}}assert.deepEqual(await readFile(exportPath),await fixtureMedia('video'));
 const first=(await run(`return (await invoke('jobs.list',{kind:'video'}))[0];`)) as Job;
 await run(`if(q('.generation-records').querySelectorAll('.generation-record').length!==1)throw Error('任务重复显示');b('复用参数').click();await wait(()=>!b('生成短片').disabled);b('图生视频').click();const before=(await invoke('drafts.get',{kind:'video'})).params;await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:''}});nav(5);await new Promise(r=>setTimeout(r,100));nav(3);await wait(()=>q('.media-default-model')?.textContent.includes('尚未配置视频默认模型'));if(!b('生成短片').disabled||!q('.generation-submit').textContent.includes('预计消耗 --'))throw Error('未配置状态错误');q('.media-default-model button').click();await wait(()=>q('#default-video'));await invoke('settings.set',{defaultModels:{text:'',imageGenerate:'fixture-image',imageEdit:'fixture-image',video:'fixture-video'}});nav(3);await wait(()=>q('.mini')&&!b('生成短片').disabled);if(JSON.stringify((await invoke('drafts.get',{kind:'video'})).params)!==JSON.stringify(before))throw Error('设置返回丢失参数');`);
 // 历史清晰度和时长不兼容时逐字段修正；旧报价不可继续提交。
 await run(`const d=await invoke('drafts.get',{kind:'video'});await invoke('drafts.save',{id:d.id,params:{...d.params,aspect:'4:3',resolution:'bad',seconds:120}});nav(5);await new Promise(r=>setTimeout(r,80));nav(3);await wait(()=>q('.generation-size [role=alert]'));if(!b('生成短片').disabled||document.querySelectorAll('.generation-size [role=alert]').length!==3)throw Error('无效字段缺少提示');const sels=q('.generation-size').querySelectorAll('select');set(sels[0],'16:9');set(sels[1],'480p');set(q('.generation-size input'),'5');await wait(()=>!b('生成短片').disabled);`);
 // 时长允许清空和逐位替换，异步能力校验不能禁用正在编辑的字段。
 await run(`const input=q('.generation-size input');set(input,'');if(input.value!==''||!b('生成短片').disabled)throw Error('清空时长被旧值覆盖');set(input,'1');await new Promise(r=>setTimeout(r,100));if(input.disabled||input.value!=='1')throw Error('能力刷新打断输入');set(input,'10');await wait(()=>!b('生成短片').disabled);if(input.value!=='10')throw Error('逐字输入失败');set(input,'111');await wait(()=>q('.generation-size input').getAttribute('aria-invalid')==='true');if(input.value!=='111'||!b('生成短片').disabled)throw Error('超限状态错误');set(input,'');set(input,'5');await wait(()=>!b('生成短片').disabled);if((await invoke('drafts.get',{kind:'video'})).params.seconds!==5)throw Error('有效时长未保存');`);
 // 使用原生键盘删除和逐字输入，覆盖真实用户而非仅DOM赋值。
 await run(`q('.generation-size input').focus();q('.generation-size input').select();`);
 win.webContents.sendInputEvent({type:'keyDown',keyCode:'Backspace'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Backspace'});
 await run(`await wait(()=>q('.generation-size input').value==='');`);
 await win.webContents.insertText('1');await new Promise(r=>setTimeout(r,150));await win.webContents.insertText('0');
 await run(`await wait(()=>q('.generation-size input').value==='10'&&!b('生成短片').disabled);q('.generation-size input').select();`);
 await win.webContents.insertText('111');await run(`await wait(()=>q('.generation-size input').value==='111'&&b('生成短片').disabled);`);
 await writeFile(join(folder,'duration-invalid.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());
 await run(`q('.generation-size input').select();`);await win.webContents.insertText('5');await run(`await wait(()=>!b('生成短片').disabled);`);
 // 模拟失败记录，重试仍走当前默认模型与新的报价确认，不自动扣费。
 const failedId=crypto.randomUUID();db.insert('jobs',failedId,{...first,id:failedId,assetId:undefined,state:'provider_failed',note:'离线验收：服务暂时不可用',at:new Date().toISOString()} satisfies Job);
 await run(`await wait(()=>q('[data-job="${failedId}"]'));q('[data-job="${failedId}"] [aria-label="重试"]').click();await wait(()=>!b('生成短片').disabled);if(q('dialog'))throw Error('重试自动提交');b('生成短片').click();await wait(()=>b('确认提交'));b('确认提交').click();await wait(async()=> (await invoke('jobs.list',{kind:'video'})).filter(j=>j.state==='ready').length===2);b('查看全部').click();await wait(()=>q('dialog .generation-records'));b('关闭').click();await wait(()=>!q('dialog'));`);
 // 图像预览传入已有位置时确认替换，取消保持原草稿。
 await run(`nav(2);await wait(()=>q('.record-thumbnail img'));[...document.querySelectorAll('.record-thumbnail img')].find(img=>!img.src.endsWith(window.qaReference)).closest('button').click();await wait(()=>b('用作短片参考'));window.qaConfirm=[];window.confirm=t=>{window.qaConfirm.push(t);return false;};b('用作短片参考').click();await new Promise(r=>setTimeout(r,100));if(q('h1').textContent!=='图像')throw Error('取消仍跳转');window.confirm=t=>{window.qaConfirm.push(t);return true;};b('用作短片参考').click();await wait(()=>q('.video-workspace .mini'));`);

 await run(`b('文生视频').click();await wait(()=>!b('生成短片').disabled);await wait(()=>!b('润色描述').disabled);const original=q('#media-prompt').value;b('润色描述').click();await wait(()=>b('填入描述词'));if(q('#media-prompt').value!==original)throw Error('润色未经确认已覆盖');b('填入描述词').click();await wait(()=>!q('dialog'));b('生成短片').click();await wait(()=>b('确认提交'));if(q('dialog').textContent.includes('参考图 1 张'))throw Error('文生请求带入参考图');b('确认提交').click();await wait(async()=> (await invoke('jobs.list',{kind:'video'})).some(j=>j.state==='ready'&&j.quote.params.mode==='text_to_video'));b('图生视频').click();await wait(()=>q('.mini'));b('清空参考图').click();await wait(()=>!q('.mini'));if(b('清空参考图')||!b('生成短片').disabled)throw Error('无参考图状态错误');b('从图像记录选图').click();await wait(()=>q('.reference-picker img'));q('.reference-picker button').click();await wait(()=>q('.mini'));`);
 console.log('VIDEO_REFERENCE_REPLACEMENT_OK');
 // 两页签及宽窄窗口截图使用真实成品记录；参照图像的列宽与操作尺寸。
 for(const width of [1440,800]){win.setContentSize(width,width===800?620:900);for(const [label,name] of [['文生视频','text'],['图生视频','image']]){await run(`b('${label}').click();await wait(()=>q('[role=tab][aria-selected=true]')?.textContent==='${label}');window.scrollTo(0,0);`);await new Promise(r=>setTimeout(r,250));await run(`if(document.documentElement.scrollWidth>innerWidth)throw Error('横向溢出');if(q('.record-thumbnail').getBoundingClientRect().width!==64)throw Error('记录缩略图尺寸不一致');if(q('#media-prompt').placeholder!=='海浪拍打礁石，镜头缓慢推向灯塔')throw Error('描述示例错误');`);console.log('VIDEO_CAPTURE',width,name);await writeFile(join(folder,width+'-video-'+name+'.png'),(await win.webContents.capturePage(undefined,{stayAwake:true})).toPNG());}}
 await run(`const row=q('[data-job="${failedId}"]');row.querySelector('[aria-label="删除记录"]').click();await wait(()=>b('确认删除'));b('确认删除').click();await wait(()=>!q('[data-job="${failedId}"]'));if((await invoke('jobs.list',{kind:'video'})).some(j=>j.id==='${failedId}'))throw Error('删除未持久化');`);
 console.log('PAPERBOAT_VIDEO_WORKBENCH_OK');console.log('PAPERBOAT_VIDEO_LAYOUT_OK');
 }finally{dialog.showSaveDialog=saveDialog;db.close();}
}

/** 隔离工作区回放既有图像和服务状态，验收圈选生成、比较、采纳、失败及换图。 */
async function verifyEditorWorkflow(win:BrowserWindow,sourceId:string,otherId:string,root:string,folder:string){
 const db=await openStore(root),chosenModel=fixtureCatalog.models.find(m=>m.modelId==='fixture-image')!,oldAspects=[...chosenModel.capabilities.aspects];chosenModel.capabilities.aspects=['1:1','16:9'];
 const resultId=crypto.randomUUID(),bytes=await readFile('out/editor-workflow-20261129/existing-result.png'),resultImage=nativeImage.createFromBuffer(bytes),internal=join('media',resultId,'original.png');await mkdir(join(root,'media',resultId),{recursive:true});await writeFile(join(root,internal),bytes);db.insert('assets',resultId,{id:resultId,kind:'image',origin:'Mock',name:'既有修图结果回放',mime:'image/png',bytes:bytes.length,sha256:'fixture',created:new Date().toISOString(),internal,...resultImage.getSize()});
 /** 使用实际DOM及IPC，等待用户可见状态，避免直接改React状态。 */
 async function run(code:string){return win.webContents.executeJavaScript(`(async()=>{const q=s=>document.querySelector(s),b=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t),invoke=async(k,a)=>{const r=await window.zhizhou.invoke(k,a);if(!r.ok)throw Error(r.error.message);return r.data;},wait=async f=>{for(let i=0;i<220;i++){if(await f())return;await new Promise(r=>setTimeout(r,30));}throw Error('P图闭环等待超时 '+${JSON.stringify(code.slice(0,130))}+' '+q('.editor-sidebar')?.innerText);},set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},mask=()=>q('[aria-label="自由圈选画布"]');${code}})()`);}
 /** 按真实画布坐标派发鼠标笔迹，圈住房屋而不修改源文件。 */
 async function stroke(selector:string,points:number[][]){const box=await run(`return q('${selector}').getBoundingClientRect().toJSON();`);const coords=points.map(([x,y])=>({x:Math.round(box.x+box.width*x),y:Math.round(box.y+box.height*y)}));win.webContents.sendInputEvent({type:'mouseMove',...coords[0]});await new Promise(r=>setTimeout(r,50));win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...coords[0]});for(const p of coords.slice(1)){win.webContents.sendInputEvent({type:'mouseMove',button:'left',modifiers:['leftbuttondown'],...p});await new Promise(r=>setTimeout(r,25));}win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...coords[coords.length-1]});await new Promise(r=>setTimeout(r,80));}
 /** 测试数据只写入隔离数据库；任务与结果仍由现有jobs.list供界面共享读取。 */
 function service(id:string,patch:Partial<Job>){if(patch.state==='running'){db.put('qa-editor-stage',id,{state:'running',progress:patch.progress??0});patch={...patch,paused:false};}const j=db.get<Job>('jobs',id)!.value;db.put('jobs',id,{...j,...patch,updated:new Date().toISOString()});}
 /** 报价确认后立即暂停Mock自动完成，便于逐阶段回放和检查防重。 */
 async function submit(label='生成修改结果'){return run(`const action=()=>b('${label}')??('${label}'==='生成修改结果'?b('再次生成'):undefined);await wait(()=>action()&&!action().disabled);action().click();await wait(()=>q('.local-edit-mark')?.naturalWidth);const quoteCount=(await invoke('jobs.list',{kind:'image'})).filter(j=>j.quote.params.mode==='inpaint').length;b('确认提交').click();b('确认提交')?.click();await wait(async()=> (await invoke('jobs.list',{kind:'image'})).filter(j=>j.quote.params.mode==='inpaint').length===quoteCount+1);const j=(await invoke('jobs.list',{kind:'image'})).filter(j=>j.quote.params.mode==='inpaint').sort((a,b)=>b.at.localeCompare(a.at))[0];await invoke('jobs.pause',{id:j.id});return j.id;`);}
 try{
  win.setContentSize(1600,1000);win.show();win.focus();await run(`q('[data-job="${sourceId}"] .record-thumbnail').click();await wait(()=>q('.image-preview-modal img')?.naturalWidth);b('去 P 图').click();await wait(()=>q('.adjust-preview')?.width>1);if(q('.crop-overlay'))throw Error('默认基础调整仍有网格');b('局部修图').click();await wait(()=>q('[aria-label="局部修图画幅"]').value==='16:9');if(q('[aria-label="局部修改描述"]').placeholder!=='移除木屋，补齐麦田，保留道路和石墙')throw Error('描述示例错误');`);
  await new Promise(r=>setTimeout(r,180));await stroke('[aria-label="自由圈选画布"]',[[.77,.3],[.95,.3],[.99,.4],[.99,.76],[.83,.76],[.76,.58],[.77,.3]]);
  await run(`if(b('清除选区').disabled)throw Error('没有圈选');b('清除选区').click();`);await run(`await wait(()=>b('撤销').disabled);`);await stroke('[aria-label="自由圈选画布"]',[[.77,.3],[.95,.3],[.99,.4],[.99,.76],[.83,.76],[.76,.58],[.77,.3]]);
  await run(`set(q('[aria-label="局部修改描述"]'),'移除木屋，补齐麦田，保留道路和石墙');`);const first=await submit();service(first,{state:'running',progress:37,paused:true});await run(`await wait(()=>q('.local-task-state progress')?.value===37);if(!b('生成中').disabled)throw Error('生成中可以重复提交');if(q('.local-edit-records [data-job="${first}"]')?.textContent.includes('37%')!==true)throw Error('右栏和记录进度不一致');`);
  await writeFile(join(folder,'01-generating.png'),(await win.webContents.capturePage()).toPNG());service(first,{state:'ready',assetId:resultId,progress:100,paused:false});
  await run(`await wait(()=>q('.editor-comparison-viewport img')?.src.includes('${resultId}')&&q('.local-task-state')?.textContent.includes('修改完成'));if(q('.image-pixel-stage img').src.split('/').pop()!=='${sourceId}'||q('.image-viewport').getBoundingClientRect().height!==0)throw Error('预览更改了源图或仍显示蒙版');const primaries=[...q('.local-edit-generation').querySelectorAll('button.primary')].filter(x=>!x.disabled);if(primaries.length!==1||primaries[0].textContent!=='用结果继续编辑')throw Error('完成态主按钮错误');b('原图').click();await wait(()=>q('.editor-comparison-viewport img').src.includes('${sourceId}'));const r=q('.editor-comparison-viewport').getBoundingClientRect().toJSON();b('修改结果').click();await wait(()=>q('.editor-comparison-viewport img').src.includes('${resultId}'));const next=q('.editor-comparison-viewport').getBoundingClientRect();if(r.width!==next.width||r.height!==next.height||getComputedStyle(q('.editor-comparison-viewport img')).objectFit!=='contain')throw Error('前后对比画布或完整显示不一致');`);
  await writeFile(join(folder,'02-completed-comparison.png'),(await win.webContents.capturePage()).toPNG());
  // 缩略图仍复用既有图片预览，四个行内图标保持顺序及提示。
  await run(`const row=q('.local-edit-records [data-job="${first}"]'),labels=[...row.querySelectorAll('.record-direct-icon')].slice(0,4).map(x=>x.getAttribute('title'));if(labels.join(',')!=='用作参考图,复用参数,去 P 图,删除记录')throw Error('记录图标顺序或提示错误');row.querySelector('.record-thumbnail').click();await wait(()=>q('.image-preview-modal'));q('.image-preview-modal [aria-label="关闭"]').click();await wait(()=>!q('.image-preview-modal'));b('用结果继续编辑').click();await wait(()=>q('.image-pixel-stage img')?.src.includes('${resultId}')&&q('.editor-sidebar button[aria-pressed=true]').textContent==='基础调整');if(q('.crop-overlay'))throw Error('结果继续编辑默认有网格');`);
  // 裁剪取消不得改变像素和最终导出，随后做实际亮度调整并另存。
  const clean=await run(`return q('.adjust-preview').toDataURL();`);await run(`b('裁剪').click();await wait(()=>q('.crop-overlay'));`);await new Promise(r=>setTimeout(r,120));await stroke('.crop-overlay',[[.98,.98],[.8,.8],[.6,.6]]);await run(`b('取消').click();await wait(()=>!q('.crop-overlay'));`);if(await run(`return q('.adjust-preview').toDataURL();`)!==clean)throw Error('取消裁剪改变调整结果');
  await run(`set(q('.editor-sidebar input[type=range]'),'115');`);await new Promise(r=>setTimeout(r,120));await writeFile(join(folder,'03-basic-adjustment.png'),(await win.webContents.capturePage()).toPNG());const choose=dialog.showSaveDialog,exportPath=join(folder,'continued-edit-export.png');dialog.showSaveDialog=(async()=>({canceled:false,filePath:exportPath})) as typeof dialog.showSaveDialog;
  try{await run(`const before=await invoke('assets.list',{});b('另存调整结果').click();await wait(async()=> (await invoke('assets.list',{})).length>before.length);await wait(()=>!b('另存调整结果').disabled);const saved=(await invoke('assets.list',{})).find(a=>!before.some(x=>x.id===a.id));if(saved.sourceId!=='${resultId}')throw Error('另存未基于采纳结果');`);for(let i=0;i<100;i++){try{await readFile(exportPath);break;}catch{await new Promise(r=>setTimeout(r,25));}}const exported=nativeImage.createFromBuffer(await readFile(exportPath));if(exported.isEmpty()||exported.toBitmap().equals(resultImage.toBitmap()))throw Error('另存未使用实际亮度调整');if(!(await readFile(join(root,internal))).equals(bytes))throw Error('采纳结果源文件被修改');}finally{dialog.showSaveDialog=choose;}
  // 返回原始横图，再次提交后模拟失败，核对描述/选区保留和重试。
  await run(`b('从生成记录选图').click();await wait(()=>q('.reference-picker'));q('.reference-picker img[src$="${sourceId}"]').closest('button').click();await wait(()=>q('.image-pixel-stage img')?.src.includes('${sourceId}')&&q('.image-pixel-stage img').complete&&q('.image-pixel-stage img').naturalWidth>1);await new Promise(r=>setTimeout(r,60));b('局部修图').click();await wait(()=>getComputedStyle(mask()).visibility==='visible'&&q('.editor-sidebar button[aria-pressed=true]').textContent==='局部修图');await wait(()=>q('[aria-label="局部修图画幅"]').value==='16:9');`);await new Promise(r=>setTimeout(r,180));await stroke('[aria-label="自由圈选画布"]',[[.77,.3],[.95,.3],[.99,.4],[.99,.76],[.83,.76],[.76,.58],[.77,.3]]);await run(`set(q('[aria-label="局部修改描述"]'),'移除木屋，补齐麦田，保留道路和石墙');`);
  await run(`if(b('清除选区').disabled)throw Error('重试场景未实际画出选区 '+JSON.stringify({visible:getComputedStyle(mask()).visibility,rect:mask().getBoundingClientRect().toJSON(),aspect:q('[aria-label="局部修图画幅"]').value,desc:q('[aria-label="局部修改描述"]').value}));`);const failed=await submit();service(failed,{state:'provider_failed',paused:false,note:'离线验收：服务生成失败'});await run(`await wait(()=>b('重试生成'));if(q('[aria-label="局部修改描述"]').value!=='移除木屋，补齐麦田，保留道路和石墙'||b('清除选区').disabled)throw Error('失败丢失输入或选区');`);const retried=await submit('重试生成');const old=db.get<Job>('jobs',failed)!.value,again=db.get<Job>('jobs',retried)!.value;if(JSON.stringify(old.quote.params)!==JSON.stringify(again.quote.params))throw Error('重试改变快照');
  // 生成中换图，旧任务完成只进记录，不能顶掉当前画布。
  await run(`b('从生成记录选图').click();await wait(()=>q('.reference-picker'));q('.reference-picker img[src$="${otherId}"]').closest('button').click();await wait(()=>q('.image-pixel-stage img')?.src.includes('${otherId}'));`);service(retried,{state:'ready',assetId:resultId,paused:false});await run(`await wait(()=>q('.local-edit-records [data-job="${retried}"] .record-thumbnail'));if(!q('.image-pixel-stage img').src.includes('${otherId}')||q('.editor-comparison-viewport'))throw Error('旧结果接管换图后的画布');`);
  // 模型不支持原图比例时必须显式选择，不能默认方图继续提交。
  chosenModel.capabilities.aspects=['1:1'];await run(`b('从生成记录选图').click();await wait(()=>q('.reference-picker'));q('.reference-picker img[src$="${sourceId}"]').closest('button').click();await wait(()=>q('.image-pixel-stage img')?.src.includes('${sourceId}')&&q('.image-pixel-stage img').complete&&q('.image-pixel-stage img').naturalWidth>1);await new Promise(r=>setTimeout(r,60));b('局部修图').click();await wait(()=>getComputedStyle(mask()).visibility==='visible'&&q('.editor-sidebar button[aria-pressed=true]').textContent==='局部修图');await wait(()=>q('.local-edit-size .field-error'));if(q('[aria-label="局部修图画幅"]').value!==''||!(b('生成修改结果')??b('再次生成')).disabled)throw Error('不支持原图比例时静默选择了画幅');set(q('[aria-label="局部修图画幅"]'),'1:1');await wait(()=>q('[aria-label="局部修图画幅"]').value==='1:1'&&!q('.local-edit-size .field-error'));`);
  win.setContentSize(800,620);await new Promise(r=>setTimeout(r,180));await run(`q('.editor-sidebar').scrollIntoView({block:'start'});if(document.documentElement.scrollWidth>innerWidth)throw Error('P图窄窗溢出');`);await new Promise(r=>setTimeout(r,120));await writeFile(join(folder,'800-unsupported-aspect.png'),(await win.webContents.capturePage()).toPNG());
  console.log('PAPERBOAT_EDITOR_WORKFLOW_OK');
 }finally{chosenModel.capabilities.aspects=oldAspects;db.close();}
}
