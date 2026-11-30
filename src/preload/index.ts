import {contextBridge,ipcRenderer} from 'electron';
import type {Bridge} from '../shared/ipc';

// 渲染层仅收到受类型约束的桥接；主进程再次校验调用名与参数。
const bridge:Bridge={invoke:(name,input)=>ipcRenderer.invoke('paperboat:invoke',name,input)};
contextBridge.exposeInMainWorld('zhizhou',bridge);
