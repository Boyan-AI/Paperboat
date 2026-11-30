import type {z} from 'zod';
import type {Handlers} from '../shared/ipc';
type Input<K extends keyof Handlers>=Handlers[K] extends {input:infer S extends z.ZodType}?z.input<S>:never;

/** 将主进程业务错误转换成界面可呈现的异常。 */
export async function call<K extends keyof Handlers>(name:K,input:Input<K>):Promise<Awaited<ReturnType<Handlers[K]>>>{const result=await window.zhizhou.invoke(name,input);if(!result.ok)throw new Error(result.error.message);return result.data;}

/** 不泄露非预期对象，只展示安全消息。 */
export function message(error:unknown){return error instanceof Error?error.message:'操作未完成';}
