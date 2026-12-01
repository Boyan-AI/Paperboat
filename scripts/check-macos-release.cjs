#!/usr/bin/env node
/** 只读核查macOS发行前置条件与应用验证状态，不导出身份、不签名、不提交公证。 */
const {spawnSync}=require('node:child_process');
const {existsSync,readFileSync}=require('node:fs');
const {resolve}=require('node:path');

/** 执行固定的系统检查，不将证书姓名、账户标识或工具原始输出写入报告。 */
function run(command,args){
  const reply=spawnSync(command,args,{encoding:'utf8',timeout:45_000,maxBuffer:1024*1024});
  return {ok:reply.status===0&&!reply.error,output:(reply.stdout||'')+(reply.stderr||'')};
}

/** 输出脱敏的可机读报告；非就绪返回2，参数或平台错误返回1。 */
function main(){
  if(process.platform!=='darwin')throw Error('此检查仅支持macOS');
  const args=process.argv.slice(2);
  if(args.length>1)throw Error('用法：npm run release:check -- [应用包路径]');
  const bundle=resolve(args[0]||'out/update-20261201/final-verified/mac-arm64/Paperboat.app');
  if(!bundle.endsWith('.app')||!existsSync(bundle))throw Error('未找到待检查的应用包，请明确提供.app路径');
  const pack=JSON.parse(readFileSync(resolve(__dirname,'../package.json'),'utf8'));
  const identities=run('/usr/bin/security',['find-identity','-v','-p','codesigning']);
  const notary=run('/usr/bin/xcrun',['notarytool','--version']);
  const details=run('/usr/bin/codesign',['-dv','--verbose=4',bundle]);
  const signature=run('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
  const gatekeeper=run('/usr/sbin/spctl',['--assess','--type','execute',bundle]);
  const ticket=run('/usr/bin/xcrun',['stapler','validate',bundle]);
  const bundleVersion=run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',resolve(bundle,'Contents/Info.plist')]);
  const applicationIdentities=identities.ok?(identities.output.match(/Developer ID Application:/g)||[]).length:null;
  const report={version:pack.version,bundleVersion:bundleVersion.ok?bundleVersion.output.trim():null,platform:process.platform,arch:process.arch,bundle,
    identityQuerySucceeded:identities.ok,developerIdApplicationCount:applicationIdentities,
    notarytoolAvailable:notary.ok,notarytoolVersion:notary.ok?notary.output.trim():null,
    notarizationCredentials:'not inspected',buildExplicitlyDisablesSigning:pack.build?.mac?.identity===null,
    signatureValid:signature.ok,developerIdSigned:details.ok&&/Authority=Developer ID Application:/.test(details.output),
    hardenedRuntime:details.ok&&/flags=.*runtime/.test(details.output),secureTimestampPresent:details.ok&&/^Timestamp=/m.test(details.output),stapledTicketValid:ticket.ok,gatekeeperAccepted:gatekeeper.ok};
  report.ready=report.bundleVersion===report.version&&report.identityQuerySucceeded&&report.developerIdApplicationCount>0&&report.notarytoolAvailable&&!report.buildExplicitlyDisablesSigning&&report.signatureValid&&report.developerIdSigned&&report.hardenedRuntime&&report.secureTimestampPresent&&report.stapledTicketValid&&report.gatekeeperAccepted;
  console.log(JSON.stringify(report,null,2));
  process.exitCode=report.ready?0:2;
}

try{main();}catch(error){console.error(error.message);process.exitCode=1;}
