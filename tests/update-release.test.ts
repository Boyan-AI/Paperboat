import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkRelease,downloadRelease,newer,trustedUpdateUrl,updateResponse} from '../src/main/update-release';

/** 回放发行元数据，明确仅验证协议边界，不作为真实安装验收。 */
function releaseFixture(){
  const bytes=Buffer.from('protocol test only'),name='Zhizhou-0.5.12-mac-arm64.dmg',base='https://github.com/Boyan-AI/Paperboat/releases/download/v0.5.12/';
  const manifest={schema:1,version:'0.5.12',artifacts:[{platform:'darwin',arch:'arm64',name,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]};
  const fetcher:typeof fetch=async input=>String(input).endsWith('/latest')?Response.json({tag_name:'v0.5.12',draft:false,prerelease:false,assets:[{name:'paperboat-update.json',size:200,browser_download_url:base+'paperboat-update.json'},{name,size:bytes.length,browser_download_url:base+name}]}):String(input).endsWith('.json')?Response.json(manifest):new Response(bytes);
  return {bytes,manifest,fetcher};
}

test('正式版数字比较及受信地址边界',()=>{
  assert.equal(newer('0.5.12','0.5.9'),true);assert.equal(newer('0.5.12','0.5.12'),false);
  assert.throws(()=>newer('0.5.12-beta','0.5.11'));
  for(const url of ['http://github.com/Boyan-AI/Paperboat/releases/download/v1/x','https://github.com/evil/repo/releases/download/x','https://github.com.evil.test/a','https://user:pass@release-assets.githubusercontent.com/a'])assert.throws(()=>trustedUpdateUrl(url));
});

test('区分没有发行、最新版、不支持、网络失败和发现更新',async()=>{
  const {fetcher}=releaseFixture();
  assert.equal((await checkRelease('0.5.11','darwin','arm64',async()=>new Response(null,{status:404}))).state,'no-release');
  assert.equal((await checkRelease('0.5.12','darwin','arm64',fetcher)).state,'latest');
  assert.equal((await checkRelease('0.5.11','linux','arm64',fetcher)).state,'unsupported');
  assert.equal((await checkRelease('0.5.11','darwin','arm64',async()=>{throw new Error('offline');})).state,'network-error');
  assert.equal((await checkRelease('0.5.11','darwin','arm64',fetcher)).state,'available');
});

test('拒绝不可信跳转、包损坏及文件覆盖',async()=>{
  await assert.rejects(updateResponse('https://api.github.com/repos/Boyan-AI/Paperboat/releases/latest',async()=>new Response(null,{status:302,headers:{location:'https://evil.test/payload'}})));
  const {bytes,fetcher}=releaseFixture(),result=await checkRelease('0.5.11','darwin','arm64',fetcher),root=await mkdtemp(join(tmpdir(),'paperboat-release-'));
  const path=join(root,'package.zip');await downloadRelease(result,path,fetcher);assert.deepEqual(await readFile(path),bytes);
  await assert.rejects(downloadRelease(result,path,fetcher));
  await assert.rejects(downloadRelease(result,join(root,'bad.zip'),async()=>new Response(Buffer.alloc(bytes.length))));
  await assert.rejects(downloadRelease(result,join(root,'short.zip'),async()=>new Response('x')));
});

test('拒绝版本与资产大小不一致的清单',async()=>{
  const {manifest,fetcher}=releaseFixture();manifest.version='0.5.13';
  assert.equal((await checkRelease('0.5.11','darwin','arm64',fetcher)).state,'network-error');
});
