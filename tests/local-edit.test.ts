import {test} from 'node:test';
import assert from 'node:assert/strict';
import {originalAspect,localTaskState} from '../src/shared/local-edit';
import type {Job} from '../src/shared/media';

// 横图输出可能存在像素取整误差，只能在模型明确支持时认定原图比例。
test('原图比例容忍取整但不会静默选近似方图',()=>{
 assert.equal(originalAspect(1254,705,['1:1','16:9']),'16:9');
 assert.equal(originalAspect(1024,1536,['1:1','2:3']),'2:3');
 assert.equal(originalAspect(1254,705,['1:1']),'');
 assert.equal(originalAspect(0,0,['1:1']),'');
});

// 下载恢复不能变成新的付费生成，接收状态未知也不能当作失败重发。
test('任务阶段区分生成失败、下载失败与未知提交',()=>{
 const state=(value:Job['state'])=>localTaskState({state:value} as Job);
 assert.equal(state('running').pending,true);
 assert.equal(state('ready').ready,true);
 assert.equal(state('provider_failed').failed,true);
 assert.equal(state('download_failed').download,true);
 assert.equal(state('download_failed').failed,false);
 assert.equal(state('submission_unknown').unknown,true);
 assert.equal(state('submission_unknown').failed,false);
 assert.equal(localTaskState().pending,false);
});
