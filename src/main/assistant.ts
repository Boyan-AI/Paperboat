import {z} from 'zod';
import {route} from './route';
import {GENERATION_TARGET_MAX} from '../shared/documents';

const operation=z.enum(['初稿','提纲','改写','润色','续写','摘要','prompt']);
/** 写作和描述词助手使用现有生成边界，不接受已移除的操作。 */
export const suggestionInput=z.strictObject({operation,source:z.string().max(24000),idea:z.string().max(8000),target:z.number().int().min(1).max(GENERATION_TARGET_MAX),model:z.string().max(200).optional(),provider:z.enum(['deepseek','grsai']).optional()});
export type SuggestionInput=z.infer<typeof suggestionInput>;
export type Suggestion={source:'Mock'|'DeepSeek'|'Grsai';text:string};

/** 固定离线文本仅用于隔离回归，不发起供应商调用。 */
export function mockSuggestion(input:SuggestionInput):Suggestion {
  const {operation:op,idea,source}=input;
  return {source:'Mock',text:op==='prompt'?`${source||idea}\n保留原有风格，明确主体、光线与画面层次。`:`${idea||source.slice(0,300)||'末班车驶入山间小站。'}\n\n风掠过站台。她抬头看了一眼时间，把车票握得更紧了。`};
}

/** 将建议作为独立接口返回，绝不直接保存到文稿。 */
export function assistant(request:(input:SuggestionInput)=>Suggestion|Promise<Suggestion>=mockSuggestion){return {'assistant.request':route(suggestionInput,request)};}
