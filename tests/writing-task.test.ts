import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateWriting,writingTask,writingStale,type WritingRequest} from '../src/renderer/writing-task';
/** 迟到结果只属于原文稿；失败保留请求且重试不改变正文快照。 */
test('写作任务按文稿隔离、拒绝重复发送并保留失败重试输入',async()=>{
 let resolve!: (value:unknown)=>void,calls=0;
 (globalThis as any).window={zhizhou:{invoke:async()=>{calls++;return new Promise(r=>resolve=r);}}};
 const request:WritingRequest={documentId:'writing-one',body:'正文',input:{operation:'初稿',source:'',idea:'海边民宿',target:100}};
 const running=generateWriting(request);await generateWriting(request);assert.equal(calls,1);
 assert.equal(writingTask('writing-one').running,true);assert.equal(writingTask('writing-two').output,undefined);
 resolve({ok:false,error:{message:'离线失败'}});await running;
 assert.equal(writingTask('writing-one').error,'离线失败');assert.deepEqual(writingTask('writing-one').request,request);
 const retry=generateWriting(request);resolve({ok:true,data:{source:'Mock',text:'独立结果'}});await retry;
 assert.equal(writingTask('writing-one').output,'独立结果');assert.equal(writingTask('writing-two').output,undefined);
 assert.equal(writingTask('writing-one').request?.body,'正文');
 assert.equal(writingStale(request,'writing-one','正文'),'');
 assert.match(writingStale(request,'writing-two','正文'),/另一份/);
 assert.match(writingStale({...request,range:{from:1,to:3,text:'正文'}},'writing-one','已改动'),/重新选择/);
 delete (globalThis as any).window;
});
