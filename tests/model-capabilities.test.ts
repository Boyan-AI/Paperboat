import {test} from 'node:test';
import assert from 'node:assert/strict';
import {blankParams,incompatible} from '../src/shared/media';
import {realCatalog} from '../src/main/grsai-media';

/** 模型切换只改变校验结果，原草稿的文字、参考素材和参数保持不变。 */
test('参考能力不足、参考图超限与清晰度组合在提交前拒绝且保留草稿',()=>{
 const model=realCatalog.models.find(m=>m.modelId==='nano-banana-2')!;
 const params={...blankParams('image'),mode:'image_to_image' as const,prompt:'保留主体',references:['one','two','three']};
 const saved=structuredClone(params);
 assert.equal(incompatible(model,params),'参考图数量不匹配');
 assert.equal(incompatible({...model,capabilities:{...model.capabilities,modes:['text_to_image']}},params),'不支持此输入方式');
 assert.deepEqual(params,saved);
 assert.equal(incompatible(model,{...params,references:['one']}),'');
 assert.equal(incompatible({...model,ready:false},{...params,references:['one']}),'维护或尚未验证');
 const video=realCatalog.models.find(m=>m.modelId==='minimax-h3')!;
 assert.equal(incompatible(video,{...blankParams('video'),resolution:'1080p',seconds:15}),'超出当前清晰度的时长限制');
});
