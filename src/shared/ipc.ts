import type {z} from 'zod';
import type {routes} from '../main/routes';
import type {updates} from '../main/updates';
export type Handlers=ReturnType<typeof routes>['handlers'] & ReturnType<typeof updates>['handlers'];
export type Result<T>={ok:true;data:T}|{ok:false;error:{code:string;message:string;retriable:boolean}};
export type Bridge={invoke<K extends keyof Handlers>(name:K,input:Handlers[K] extends {input:infer S extends z.ZodType}?z.input<S>:never):Promise<Result<Awaited<ReturnType<Handlers[K]>>>>};
declare global { interface Window {zhizhou:Bridge} }
