import {z} from 'zod';

/** 写作单次生成目标上限，不限制本地文稿长度。 */
export const GENERATION_TARGET_MAX=20_000;

/** 兼容历史文稿保存的大目标值，展示和发送时再应用当前上限。 */
export function limitGenerationTarget(target:number){return Math.min(target,GENERATION_TARGET_MAX);}

// 写作文稿契约；保留正文换行和历史目标值，不再承载结构化编排数据。
const text=z.string().max(300_000);
export const titleSchema=z.string().trim().min(1).max(160);
// AI 草稿可选：旧版本的本地文稿无需迁移。
export const docFields=z.strictObject({title:titleSchema,body:text,idea:text,output:text.optional(),acceptedOutput:text.optional(),target:z.number().int().min(1).max(100000)});
export type Fields=z.infer<typeof docFields>;
export type Doc=Fields&{id:string;kind:'article';created:string;updated:string;revision:number};

/** 以 Unicode 码点计数，忽略空白。 */
export function wordCount(text:string){return Array.from(text.replace(/\s/gu,'')).length;}
