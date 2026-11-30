import {app,BrowserWindow,ipcMain,net,protocol,dialog,Menu} from 'electron';
import {join,resolve,sep,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openStore} from './store';
import {routes} from './routes';
import {AppError} from './errors';
import {updates,acknowledgeUpdate} from './updates';

const origin='paperboat://app';
const ui=join(__dirname,'ui');
const smoke=process.argv.includes('--paperboat-smoke') && !app.isPackaged;
app.setName('Paperboat');
// 显式的数据目录用于可迁移安装及隔离验收；默认仍使用 Electron 的系统数据目录。
const dataArgument=process.argv.find(value=>value.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
if(dataArgument&&isAbsolute(dataArgument))app.setPath('userData',dataArgument);
if(smoke && process.env.PAPERBOAT_SMOKE_DATA) app.setPath('userData',process.env.PAPERBOAT_SMOKE_DATA);
protocol.registerSchemesAsPrivileged([{scheme:'paperboat',privileges:{standard:true,secure:true,stream:true,supportFetchAPI:true}}]);

/** 只允许应用窗口从明确列出的桥接接口调用主进程。 */
async function start(){
  const root=app.getPath('userData');
  const db=await openStore(root);
  const replay=smoke? await (await import('./smoke')).grsaiReplay():undefined;
  const api=routes(db,root,replay,smoke);
  const updater=updates(db,root,app.isPackaged&&!smoke);
  Object.assign(api.handlers,updater.handlers);
  // 默认模型专项验收仅在隔离烟测中注入一次目录失败，以验证真实 IPC 重试。
  if(smoke&&process.env.PAPERBOAT_QA_DEFAULT_MODELS){
    const status=api.handlers['catalog.status'];let fail=true;
    api.handlers['catalog.status']=Object.assign((input:unknown)=>{if(fail){fail=false;throw new AppError('QA_CATALOG','离线验收：模型目录暂不可用',true);}return status(input);},status);
  }
  let window:BrowserWindow|null=null;
  protocol.handle('paperboat',request=>{
    const url=new URL(request.url);
    if(url.host!=='app'||!['GET','HEAD'].includes(request.method)) return new Response(null,{status:404});
    if(url.pathname.startsWith('/local/')) return api.media(url.pathname.slice(7),request);
    const path=resolve(ui,`.${decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname)}`);
    if(!path.startsWith(ui+sep)) return new Response(null,{status:404});
    return net.fetch(pathToFileURL(path).href,{headers:request.headers,method:request.method});
  });
  ipcMain.handle('paperboat:invoke',async(event,name:unknown,input:unknown)=>{
    const sender=event.senderFrame;
    if(!window||event.sender!==window.webContents||!sender||sender!==event.sender.mainFrame||sender.url!==`${origin}/index.html`||typeof name!=='string'||!Object.hasOwn(api.handlers,name)) return {ok:false,error:{code:'UNAUTHORIZED',message:'无权调用该接口',retriable:false}};
    try{
      const result=await api.handlers[name as keyof typeof api.handlers](input);
      return {ok:true,data:result};
    }catch(error){
      return {ok:false,error:error instanceof AppError?{code:error.code,message:error.message,retriable:error.retriable}:{code:'LOCAL_ERROR',message:'本机操作失败，请检查输入或磁盘状态',retriable:false}};
    }
  });
  /** 创建隔离的应用窗口并禁止离开应用页面。 */
  async function open(){
    if(window)return;
    // 仅在验收窗口允许运行大于物理屏幕的视口。
    const win=new BrowserWindow({width:1440,height:900,minWidth:800,minHeight:620,enableLargerThanScreen:smoke,show:false,backgroundColor:'#f6f2e9',title:'纸舟',webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,devTools:!app.isPackaged}});
    window=win;
    // 图片使用原生菜单复制已解码图像；仅接受本应用受控素材，不读取外部地址。
    win.webContents.on('context-menu',(_event,params)=>{let local=false;try{const url=new URL(params.srcURL);local=url.protocol==='paperboat:'&&url.host==='app'&&url.pathname.startsWith('/local/');}catch{/* 非图片或无效地址不提供图像菜单。 */}if(params.mediaType!=='image'||!local)return;Menu.buildFromTemplate([{label:'复制图片',click:()=>win.webContents.copyImageAt(params.x,params.y)}]).popup({window:win});});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
    win.on('closed',()=>{window=null;});
    if(!smoke) win.once('ready-to-show',()=>win.show());
    await win.loadURL(`${origin}/index.html`);
    if(!smoke)await acknowledgeUpdate(root);
    if(smoke){
      try{
        const {smokeDesktop}=await import('./smoke');
        await smokeDesktop(win,replay?.nativeClipboard??false);
        console.log('PAPERBOAT_DESKTOP_OK');
        app.exit(0);
      }catch(error){console.error(error);app.exit(1);}
    }
  }
  await open();
  app.on('activate',()=>{void open().catch(()=>app.exit(1));});
  app.once('will-quit',()=>{updater.stop();api.stop();db.close();});
}

if(!app.requestSingleInstanceLock()) app.exit(0);
else void app.whenReady().then(start).catch(error=>{if(smoke) console.error(error);else dialog.showErrorBox('纸舟无法启动','无法打开本机工作区。请检查磁盘权限或数据库版本。');app.exit(1);});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
