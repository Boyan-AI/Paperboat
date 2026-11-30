import {z} from 'zod';

// 底图和笔迹独立保存；限制坐标、点数及样式，避免把任意内容交给画布。
const point=z.strictObject({x:z.number().min(-10).max(10),y:z.number().min(-10).max(10)});
const stroke=z.strictObject({points:z.array(point).min(1).max(2500),color:z.string().regex(/^#[0-9a-f]{6}$/i),width:z.number().min(1).max(160),mask:z.boolean()});
export const editSchema=z.strictObject({rotate:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]),flip:z.boolean(),crop:z.number().int().min(25).max(100),brightness:z.number().int().min(20).max(180),saturation:z.number().int().min(0).max(200),layer:z.boolean(),strokes:z.array(stroke).max(160)}).refine(s=>s.strokes.reduce((n,p)=>n+p.points.length,0)<=30000);
export type ImageEdit=z.infer<typeof editSchema>;
export type Stroke=z.infer<typeof stroke>;
export const baseEdit:ImageEdit={rotate:0,flip:false,crop:100,brightness:100,saturation:100,layer:true,strokes:[]};
