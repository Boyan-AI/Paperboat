import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Usage} from '../src/shared/media';
import {usageCost,filterUsage,usageTime,taskName,usageCsvRows} from '../src/shared/usage';
const base:Usage={id:'a',at:'2026-11-29T01:00:00Z',service:'DeepSeek',source:'真实',model:'deepseek-flash',state:'待核对'};
test('费用区分零、小额、未提供、自动补齐及历史未知',()=>{
 assert.equal(usageCost({...base,cost:0,costUnit:'CNY'}).label,'¥0.00');
 assert.equal(usageCost({...base,cost:0.000001,costUnit:'CNY'}).label,'¥0.000001');
 assert.equal(usageCost({...base,credits:0,state:'已确认'}).label,'0 积分');
 assert.equal(usageCost({...base,credits:10,state:'估算'}).label,'--');
 assert.equal(usageCost({...base,costMissing:'not_provided'}).label,'--');
 assert.equal(usageCost({...base,costMissing:'pending'}).label,'--');
 assert.equal(usageCost(base).label,'--');assert.equal(taskName(), '未知任务');
});
test('筛选倒序、当地日历范围、自定义边界和跨页 CSV 空零',()=>{
 const now=new Date('2026-11-29T12:00:00');const rows=Array.from({length:25},(_,i)=>({...base,id:String(i),at:new Date(now.getTime()-i*3600000).toISOString(),cost:i===0?0:undefined,costUnit:'CNY'}));
 const all=filterUsage(rows,'7','','','', '',now);assert.equal(all.length,25);assert.equal(all[0].id,'0');
 assert.equal(filterUsage(rows,'all','Grsai','').length,0);
 assert.equal(filterUsage(rows,'custom','','','2026-11-29','2026-11-28').length,0);
 const csv=usageCsvRows(all);assert.equal(csv.length,26);assert.equal(csv[1][5],0);assert.equal(csv[2][5],undefined);assert.match(String(csv[2][7]),/历史记录/);
 assert.match(usageTime(base.at,true),/^2026-.* UTC[+-]\d{2}:\d{2}$/);assert.match(usageTime(base.at),/^11-29 \d{2}:00:00$/);
});

test('旧任务显示、筛选与 CSV 共用映射，原始值保留',()=>{
 const operations=['draft','初稿','shots','expand','生成分镜','扩写','alien',undefined];
 const rows=operations.map((operation,i)=>({...base,id:String(i),operation}));
 assert.deepEqual(rows.map(x=>taskName(x.operation)),['初稿','初稿','生成分镜','扩写','生成分镜','扩写','未知任务','未知任务']);
 for(const name of ['初稿','生成分镜','扩写','未知任务']){const found=filterUsage(rows,'all','',name);assert.equal(found.length,2);assert.ok(usageCsvRows(found).slice(1).every(x=>x[4]===name));}
 assert.deepEqual(rows.map(x=>x.operation),operations);assert.equal(taskName('toString'),'未知任务');
 assert.equal(usageCost(base).reason,'这条历史记录没有可确认的费用数据。');assert.equal(usageCost({...base,costMissing:'not_provided'}).reason,'服务未提供这笔费用。');
});

// 缺失原因保留在导出中，未知数值不得用显示占位或零填充。
test('缺失费用导出为空，明确零为数值零且原因不丢失',()=>{
 for(const costMissing of ['not_provided','pending','unknown'] as const){const row={...base,costMissing};assert.equal(usageCost(row).label,'--');assert.equal(usageCsvRows([row])[1][5],undefined);assert.ok(usageCsvRows([row])[1][7]);assert.equal(row.costMissing,costMissing);}
 assert.equal(usageCsvRows([{...base,cost:0,costUnit:'CNY'}])[1][5],0);
 assert.equal(usageCsvRows([{...base,credits:0,state:'已确认'}])[1][5],0);
});
