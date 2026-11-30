import {useState} from 'react';
import {GENERATION_TARGET_MAX,limitGenerationTarget} from '../shared/documents';

/** 所有目标字数输入共用回填行为；空值只用于编辑，不覆盖已存目标。 */
export function TargetWords({value,update,notify}:{value:number;update:(value:number)=>void;notify:(text:string)=>void}){
 const [empty,setEmpty]=useState(false);
 return <label><span>目标字数</span><input type="number" min={1} max={GENERATION_TARGET_MAX} value={empty?'':limitGenerationTarget(value)} onBlur={()=>setEmpty(false)} onChange={e=>{
  const n=e.currentTarget.valueAsNumber;
  if(Number.isNaN(n)){setEmpty(true);return;}
  setEmpty(false);
  const next=limitGenerationTarget(Math.max(1,Math.trunc(n)));
  if(n>GENERATION_TARGET_MAX)notify(`单次生成最多支持 ${GENERATION_TARGET_MAX.toLocaleString('en-US')} 字，已自动调整。`);
  if(next!==value)update(next);
 }}/></label>;
}
