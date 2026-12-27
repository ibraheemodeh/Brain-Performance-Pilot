'use strict';
// Common private synthetic benchmark; no shell, network, package installs or
// real data. Caller must independently pin the exact manifest SHA before run.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {TextDecoder}=require('node:util');
const expectedHashes=Object.freeze({
 baseline:'31add69dcaf52dc8497e4785aea2e23fe2b6786a8f42eef56805cb9250927604',
 team:'ebc273cab245afc4876d6b8ef8de7cf9a6506d334f8863554afde520f9c4d0c8'
});
const SPEC='f8974f07b26770ad7be5d8e5ff60f006341945f581945a18f75ad6ebf75d518a';
const HEADER='asset_id,name,site,status,warranty_end,support_end';
const CAP=1048576,TIMEOUT=10000;
const hash=b=>createHash('sha256').update(b).digest('hex');
const utf8=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
function readRegular(file){
 const resolved=fs.realpathSync(path.resolve(file));
 if(!fs.statSync(resolved).isFile())throw Error('NOT_REGULAR_FILE');
 return {resolved,bytes:fs.readFileSync(resolved)};
}
function dataRows(n,header=HEADER){
 const rows=[header];
 for(let i=1;i<=n;i++)rows.push('P-'+String(i).padStart(4,'0')+',Synthetic Asset,TEST-SITE,IN_SERVICE,,');
 return rows.join('\n')+'\n';
}
function inputBytes(c){
 switch(c.inputKind){
  case undefined:return Buffer.from(c.input,'utf8');
  case 'invalidUtf8':return Buffer.concat([Buffer.from(HEADER+'\nA-1,Asset','utf8'),Buffer.from([0xC3,0x28]),Buffer.from(',Site,IN_SERVICE,,\n','utf8')]);
  case 'byteLimit':return Buffer.alloc(CAP+1,0x41);
  case 'oversizedMalformed':return Buffer.alloc(CAP+1,0);
  case 'recordLimit':return Buffer.from(dataRows(5001),'utf8');
  case 'wrongHeaderTooManyRows':return Buffer.from(dataRows(5001,'wrong'),'utf8');
  case 'tooManyRowsMalformedTail':return Buffer.from(dataRows(5001)+'BROKEN,"unclosed','utf8');
  case 'exactByteLimit':{
   const pre=Buffer.from(HEADER+'\nX-1,','utf8'),post=Buffer.from(',Site,IN_SERVICE,,\n','utf8');
   const result=Buffer.concat([pre,Buffer.alloc(CAP-pre.length-post.length,0x41),post]);
   assert.equal(result.length,CAP);return result;
  }
  default:throw Error('INVALID_FIXTURE_KIND');
 }
}
function launch(file,args,input){
 const start=process.hrtime.bigint();
 // Node binary path is exact. Environment does not carry auth or secrets.
 const r=spawnSync(process.execPath,[file,...args],{
  input,timeout:TIMEOUT,maxBuffer:CAP,windowsHide:true,
  env:{LANG:'C.UTF-8',LC_ALL:'C.UTF-8',TZ:'UTC',NODE_DISABLE_COLORS:'1'},
  stdio:['pipe','pipe','pipe']
 });
 const elapsedMs=Number(process.hrtime.bigint()-start)/1e6;
 if(r.error||r.signal||typeof r.status!=='number')return {failure:r.error?.code==='ETIMEDOUT'?'TIMEOUT':r.error?.code==='ENOBUFS'?'OUTPUT_LIMIT':'PROCESS_ERROR',elapsedMs};
 const stdout=r.stdout,stderr=r.stderr;
 if(!Buffer.isBuffer(stdout)||!Buffer.isBuffer(stderr)||stdout.length+stderr.length>CAP)return {failure:'OUTPUT_LIMIT',elapsedMs};
 return {status:r.status,stdout,stderr,elapsedMs};
}
function check(c,r){
 if(r.failure)return r.failure;
 if(r.status!==c.expectedExit)return 'EXIT_MISMATCH';
 let out,err;
 try{out=utf8(r.stdout);err=utf8(r.stderr)}catch{return 'NON_UTF8_OUTPUT'}
 if(c.expectedStderr===''){
  if(err!=='')return 'STDERR_NOT_EMPTY';
 }else if(![c.expectedStderr,c.expectedStderr+'\n',c.expectedStderr+'\r\n'].includes(err))return 'STDERR_CODE_MISMATCH';
 if(c.expectedReport===null){if(r.stdout.length!==0)return 'UNEXPECTED_STDOUT';}
 else {
  let parsed;try{parsed=JSON.parse(out)}catch{return 'INVALID_JSON'}
  try{assert.deepStrictEqual(parsed,c.expectedReport)}catch{return 'REPORT_MISMATCH'}
 }
 if(c.forbidden?.some(s=>out.includes(s)||err.includes(s)))return 'RAW_SENTINEL_ECHO';
 return null;
}
function caseResult(file,c){
 const input=inputBytes(c),r=launch(file,c.args,input),failure=check(c,r);
 return {id:c.id,pass:failure===null,reason:failure,actualExit:r.status??null};
}
function deterministic(file,c){
 const input=inputBytes(c),outputs=[],failures=[];
 for(let i=0;i<3;i++){
  const r=launch(file,c.args,input),failure=check(c,r);
  failures.push(failure);
  if(failure===null)outputs.push([r.status,hash(r.stdout),hash(r.stderr)]);
 }
 const exact=outputs.length===3&&outputs.every(o=>o.every((v,i)=>v===outputs[0][i]));
 return {runs:3,correctRuns:outputs.length,byteIdentical:exact,pass:exact,failures};
}
function performance(file){
 const input=Buffer.from(dataRows(5000),'utf8');
 assert.ok(input.length<=CAP);
 const expectedReport={asOf:'2030-01-01',totalRows:5000,validRows:5000,invalidRows:0,
  statusCounts:{IN_SERVICE:5000,OUT_OF_SERVICE:0,RETIRED:0},
  warranty:{expired:0,due30:0,current:0,unknown:5000},support:{expired:0,due30:0,current:0,unknown:5000},issues:[]};
 const fixture={args:['--as-of','2030-01-01'],expectedExit:0,expectedReport,expectedStderr:''};
 const times=[],failures=[];
 for(let i=0;i<3;i++){
  const r=launch(file,fixture.args,input),failure=check(fixture,r);failures.push(failure);times.push(r.elapsedMs);
 }
 const valid=failures.filter(x=>x===null).length,ordered=times.slice().sort((a,b)=>a-b);
 // The n=3 nearest-rank p95 equals max; times are CLI wall time including spawn.
 const medianMs=valid===3?ordered[1]:null,maxMs=valid===3?ordered[2]:null;
 return {rows:5000,inputBytes:input.length,runs:3,correctRuns:valid,failures,
  elapsedMs:times.map(x=>Math.round(x)),medianMs:medianMs===null?null:Math.round(medianMs),p95NearestRankMs:maxMs===null?null:Math.round(maxMs),maxMs:maxMs===null?null:Math.round(maxMs),
  targetMedianMs:1000,targetMaxMs:3000,targetMet:valid===3&&medianMs<=1000&&maxMs<=3000};
}
function main(){
 const argv=process.argv.slice(2);
 if(argv.length!==4||!/^[a-f0-9]{64}$/.test(argv[3]))throw Error('USAGE_BASELINE_TEAM_MANIFEST_MANIFEST_SHA256');
 // Both implementations frozen and verified before parsing any oracle.
 const baseline=readRegular(argv[0]),team=readRegular(argv[1]);
 if(hash(baseline.bytes)!==expectedHashes.baseline||hash(team.bytes)!==expectedHashes.team)throw Error('CANDIDATE_HASH_MISMATCH');
 const raw=readRegular(argv[2]);if(hash(raw.bytes)!==argv[3])throw Error('MANIFEST_HASH_MISMATCH');
 const m=JSON.parse(utf8(raw.bytes));
 if(m.version!==1||m.specSha256!==SPEC||m.candidateSourceHashes?.baseline!==expectedHashes.baseline||m.candidateSourceHashes?.team!==expectedHashes.team||!Array.isArray(m.cases)||m.cases.length!==37)throw Error('MANIFEST_SCHEMA_MISMATCH');
 const ids=m.cases.map(c=>c.id);
 if(new Set(ids).size!==ids.length||!ids.includes('primary-50'))throw Error('CASE_ID_MISMATCH');
 const primary=m.cases.find(c=>c.id==='primary-50');
 if(primary.expectedReport?.totalRows!==50||primary.expectedReport?.invalidRows!==8||primary.expectedReport?.issues?.length!==8||primary.expectedExit!==1)throw Error('PRIMARY_ORACLE_MISMATCH');
 const result={benchmark:'synthetic-inventory-common',node:process.version,platform:process.platform,arch:process.arch,
  specSha256:SPEC,manifestSha256:hash(raw.bytes),primaryFixtureSha256:hash(inputBytes(primary)),
  primaryExpectedJsonSha256:hash(Buffer.from(JSON.stringify(primary.expectedReport),'utf8')),candidates:{}};
 // Interleave functional case executions so both candidates see comparable
 // runner conditions; alternate order deterministically across suite.
 const files={baseline:baseline.resolved,team:team.resolved},reports={baseline:[],team:[]};
 for(let i=0;i<m.cases.length;i++){
  const order=i%2===0?['baseline','team']:['team','baseline'];
  for(const label of order)reports[label].push(caseResult(files[label],m.cases[i]));
 }
 // Three repeats per candidate, independent from correctness denominator.
 for(const label of ['baseline','team']){
  const cases=reports[label],pass=cases.filter(x=>x.pass).length;
  result.candidates[label]={sourceSha256:expectedHashes[label],correctness:{passed:pass,failed:cases.length-pass,total:cases.length,cases},
   determinism:deterministic(files[label],primary),performance:performance(files[label])};
 }
 for(const label of ['baseline','team']){
  const x=result.candidates[label];
  x.objective={correctness:x.correctness.failed===0,determinism:x.determinism.pass,performanceCorrect:x.performance.correctRuns===3,performanceTarget:x.performance.targetMet===true};
 }
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
 // Correctness/determinism/performance output correctness are hard gates.
 // Timing target measured separately, not a reason to hide results.
 if(Object.values(result.candidates).some(x=>!x.objective.correctness||!x.objective.determinism||!x.objective.performanceCorrect))process.exitCode=1;
}
try{main()}catch{process.stderr.write('BENCHMARK_SETUP_ERROR\n');process.exitCode=2;}
