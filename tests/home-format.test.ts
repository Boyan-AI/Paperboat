import assert from 'node:assert/strict';
import {test} from 'node:test';
import {groupedCredits,homeTime} from '../src/renderer/home-format';

/** 积分格式化不损失精度，零值与日期跨天保持真实语义。 */
test('首页积分分组和本地日期显示',()=>{
 assert.equal(groupedCredits('570286'),'570,286');
 assert.equal(groupedCredits('0'),'0');
 assert.equal(groupedCredits('12345678901234567890.0010'),'12,345,678,901,234,567,890.0010');
 assert.equal(homeTime(new Date(2026,10,29,1,30).toISOString(),new Date(2026,10,29,20)), '今天 01:30');
 assert.ok(!homeTime(new Date(2026,10,28,1,30).toISOString(),new Date(2026,10,29)).startsWith('今天'));
});
