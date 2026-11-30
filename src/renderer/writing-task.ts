import {useSyncExternalStore} from 'react';
import type {SuggestionInput} from '../main/assistant';
import type {WritingSelection} from './writing-pane';
import {isWritingClarification} from '../shared/writing';
import {call,message} from './api';
export type WritingRequest={documentId:string;input:SuggestionInput;body:string;range?:WritingSelection};
export type WritingTask={request?:WritingRequest;running?:boolean;output?:string;error?:string;open?:boolean;clarification?:boolean};
const tasks=new Map<string,WritingTask>(),listeners=new Set<()=>void>(),empty:WritingTask={};
/** 每份文稿独立保存会话内请求与结果；切换页面不丢失进行中的操作。 */
export function writingTask(id:string){return tasks.get(id)??empty;}
/** 只通知订阅者，迟到结果永远更新发起请求的文稿，不自动写入正文。 */
export function updateWritingTask(id:string,patch:WritingTask){tasks.set(id,{...writingTask(id),...patch});listeners.forEach(notify=>notify());}
/** 稳定订阅按文稿隔离的请求快照。 */
function subscribe(notify:()=>void){listeners.add(notify);return ()=>{listeners.delete(notify);};}
/** 页面重开读取同一任务，避免异步回调依赖已经卸载的编辑器。 */
export function useWritingTask(id:string){return useSyncExternalStore(subscribe,()=>writingTask(id));}
/** 单份文稿只允许一笔进行中请求；失败保留原请求，重试才重新发送。 */
export async function generateWriting(request:WritingRequest){
 const id=request.documentId;if(writingTask(id).running)return;
 updateWritingTask(id,{request,running:true,open:true,error:undefined,output:undefined,clarification:false});
 try{const result=await call('assistant.request',request.input);updateWritingTask(id,{running:false,output:result.text,clarification:isWritingClarification(result.text)});}
 catch(error){updateWritingTask(id,{running:false,error:message(error)});}
}
/** 全文替换或选段替换只接受原始正文快照；插入不会覆盖手写内容。 */
export function writingStale(request:WritingRequest,id:string,body:string){return request.documentId!==id?'结果属于另一份文稿。':request.body!==body?request.range?'原选段或正文已变动，请重新选择后润色。':'正文已变化，请重新生成后再替换。':'';}
