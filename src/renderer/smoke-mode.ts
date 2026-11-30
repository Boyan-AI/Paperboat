import {createContext} from 'react';

/** 默认关闭模拟入口；仅接受主进程在隔离烟测中开启。 */
export const SmokeMode=createContext(false);
