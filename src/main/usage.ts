import {dialog} from 'electron';
import {writeFile} from 'node:fs/promises';
import {z} from 'zod';
import type {Store} from './store';
import type {Usage} from '../shared/media';
import {usageCsvRows} from '../shared/usage';
import {id,route} from './route';

/** 避免表格软件执行模型或任务名称中的计算式。 */
export function csvCell(raw:unknown){let s=String(raw??'');if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}

/** 导出用户当前选择的本机账本子集。 */
export function usageExport(db:Store,allowMock=false,list=()=>db.list<Usage>('usage').map(x=>x.value)){return {'usage.export':route(z.strictObject({ids:z.array(id)}),async({ids})=>{
 const subset=new Set(ids);const rows=list().filter(x=>subset.has(x.id)&&(allowMock||x.source==='真实'));
 const file=await dialog.showSaveDialog({defaultPath:'纸舟-用量.csv',filters:[{name:'CSV',extensions:['csv']}]});if(file.canceled||!file.filePath)return false;
 const lines=usageCsvRows(rows);
 await writeFile(file.filePath,'﻿'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n'),'utf8');return true;
})};}
