import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root,'.build'),{recursive:true});
const home = await mkdtemp(path.join(root,'.build/electron-smoke-'));
const data = path.join(home,'data'); await mkdir(data);
const settings = {sdkRoot:'',adbPath:path.join(home,'missing-adb'),firebasePath:'',appId:'1:528923424982:android:46195f809d709f94'};
await writeFile(path.join(data,'settings.json'),JSON.stringify(settings,null,2));
await writeFile(path.join(data,'history.json'),'[]');
const packaged = process.argv.indexOf('--packaged');
const executable = packaged >= 0 ? path.resolve(process.argv[packaged+1]) : (await import('electron')).default;
const args = packaged >= 0 ? ['--smoke-test'] : ['.','--smoke-test'];
const env = {...process.env,DEVKIT_SMOKE_TEST:'1',DEVKIT_DESKTOP_HOME:home,DEVKIT_DATA_DIR:data,DEVKIT_ELECTRON_PROFILE:path.join(home,'profile')};
delete env.ELECTRON_RUN_AS_NODE;
console.log('Smoke test data: ' + home);
const child = spawn(executable,args,{cwd:packaged >= 0 ? path.dirname(executable) : root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let output=''; child.stdout.on('data',chunk=>{output+=chunk}); child.stderr.on('data',chunk=>{output+=chunk});
const timer=setTimeout(()=>child.kill(),90000);
const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)}).finally(()=>clearTimeout(timer));
let report; try{report=JSON.parse(await readFile(path.join(home,'electron-smoke.json'),'utf8'))}catch{throw new Error('Missing Electron smoke report. '+output)}
assert.equal(code,0,output+'\n'+JSON.stringify(report)); assert.equal(report.ok,true,JSON.stringify(report));
// Saving settings also stores the performance monitor defaults.
assert.deepEqual(JSON.parse(await readFile(path.join(data,'settings.json'),'utf8')),{...settings,pmd3Path:'',perf:{intervalMs:1000,reconnectTimeoutMs:30000}});
assert.deepEqual(JSON.parse(await readFile(path.join(data,'history.json'),'utf8')),[]);
let reachable=false;try{await fetch(report.url+'/api/health',{signal:AbortSignal.timeout(1500)});reachable=true}catch{}
assert.equal(reachable,false,'Backend must stop when Electron exits');
// The MCP stdio bridge runs on the Devkit executable itself (no Node install needed).
const resources = packaged >= 0 ? path.join(path.dirname(executable), process.platform === 'darwin' ? '../Resources' : 'resources') : null;
const bridge = resources ? path.join(resources, 'app.asar.unpacked/server/mcp-bridge.mjs') : path.join(root, 'server/mcp-bridge.mjs');
const bridgeChild = spawn(executable, [bridge], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DEVKIT_MCP_DISCOVERY: path.join(home, 'no-devkit.json') }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
let bridgeOutput = '', bridgeErrors = ''; bridgeChild.stdout.on('data', chunk => { bridgeOutput += chunk; }); bridgeChild.stderr.on('data', chunk => { bridgeErrors += chunk; });
bridgeChild.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } }) + '\n');
const bridgeTimer = setTimeout(() => bridgeChild.kill(), 20000);
const bridgeCode = await new Promise((resolve, reject) => { bridgeChild.once('error', reject); bridgeChild.once('close', resolve); }).finally(() => clearTimeout(bridgeTimer));
assert.equal(bridgeCode, 0, bridgeErrors);
const bridgeReply = JSON.parse(bridgeOutput.trim());
assert.equal(bridgeReply.result.serverInfo.name, 'devkit', bridgeOutput);
assert.equal(bridgeReply.result.serverInfo.version, report.version, 'bridge reads the version from the app package');
console.log(JSON.stringify({...report,shutdownVerified:true,dataPreserved:true,mcpBridge:true},null,2));
