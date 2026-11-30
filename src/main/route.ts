import {z} from 'zod';
import {AppError} from './errors';

/** 从允许列表解码单条 IPC 参数，拒绝多余字段。 */
export function route<S extends z.ZodType,T>(schema:S,fn:(input:z.output<S>)=>T){return Object.assign((value:unknown):T=>{const parsed=schema.safeParse(value);if(!parsed.success)throw new AppError('INVALID_INPUT','请求参数不正确');return fn(parsed.data);},{input:schema});}
export const empty=z.strictObject({});
export const id=z.uuid();
export const provider=z.enum(['deepseek','grsai']);
