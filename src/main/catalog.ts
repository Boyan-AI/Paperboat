import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import schema from '../../contracts/model-catalog.schema.json';
import example from '../../contracts/model-catalog.example.json';
import type {Catalog} from '../shared/media';
import {AppError} from './errors';

const validator=addFormats(new Ajv2020({strict:false})).compile<Catalog>(schema);

/** 在接纳目录前同时校验 JSON 契约、环境和跨字段约束。 */
export function validateCatalog(data:unknown,environment:Catalog['environment']){
 if(!validator(data)||data.environment!==environment)throw new AppError('BAD_CATALOG','目录结构或环境不正确');
 const begin=Date.parse(data.publishedAt),end=Date.parse(data.expiresAt);
 if(begin>=end||data.models.length>500||new Set(data.models.map(v=>v.modelId)).size!==data.models.length)throw new AppError('BAD_CATALOG','目录日期或模型编号不正确');
 for(const {capabilities:c,pricing:p} of data.models){
   if((c.minSeconds??0)>(c.maxSeconds??Infinity)||Object.entries(c.maxSecondsByResolution??{}).some(([r,s])=>!c.resolutions.includes(r)||s<(c.minSeconds??1)||s>(c.maxSeconds??Infinity)))throw new AppError('BAD_CATALOG','清晰度与时长规则不一致');
   if(p&&(Date.parse(p.validUntil)<=begin||Object.entries(p.ratesByResolution).some(([r,v])=>!c.resolutions.includes(r)||!Number.isSafeInteger(v))))throw new AppError('BAD_CATALOG','目录费率不正确');
 }
 return data;
}
export const fixtureCatalog=validateCatalog(example,'fixture');
