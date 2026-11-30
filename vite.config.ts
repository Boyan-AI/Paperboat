import {defineConfig} from 'vite';
// 产物在桌面受控协议下以相对路径加载。
export default defineConfig({base:'./', build:{outDir:'dist/ui'}});
