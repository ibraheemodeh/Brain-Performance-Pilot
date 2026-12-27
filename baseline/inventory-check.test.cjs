'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const cli = join(__dirname, 'inventory-check.cjs');
const H = 'asset_id,name,site,status,warranty_end,support_end';
const D = '2024-02-01';
const standardArgs = ['--as-of', D];
function run(input, args = standardArgs) {
  const child = spawnSync(process.execPath, [cli, ...args], {
    input, encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024
  });
  assert.equal(child.error, undefined);
  return child;
}
function fatal(input, code, args = standardArgs) {
  const result = run(input, args);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, code + '\n');
}
function completed(input, expected, args = standardArgs) {
  const result = run(input, args);
  assert.equal(result.status, expected.issues.length === 0 ? 0 : 1);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), expected);
  assert.equal(result.stdout, JSON.stringify(expected) + '\n');
}
function emptyReport(asOf = D) {
  return { asOf, totalRows: 0, validRows: 0, invalidRows: 0,
    statusCounts: { IN_SERVICE: 0, OUT_OF_SERVICE: 0, RETIRED: 0 },
    warranty: { expired: 0, due30: 0, current: 0, unknown: 0 },
    support: { expired: 0, due30: 0, current: 0, unknown: 0 }, issues: [] };
}
test('exact header, header-only and optional final line ending', () => {
  for (const input of [H, H + '\n', H + '\r\n', '\uFEFF' + H]) completed(input, emptyReport());
});
test('date boundaries, statuses, Unicode quoted comma and escaped quotes', () => {
  const input = H + '\r\n' +
    'A1,"مضخة, ""ألف""",موقع,IN_SERVICE,2024-01-31,2024-02-01\n' +
    'B2,UPS,DC,OUT_OF_SERVICE,2024-03-02,2024-03-03\r\n' +
    'C3,Generator,DC,RETIRED,,';
  completed(input, { asOf:D, totalRows:3, validRows:3, invalidRows:0,
    statusCounts:{IN_SERVICE:1,OUT_OF_SERVICE:1,RETIRED:1},
    warranty:{expired:1,due30:1,current:0,unknown:1},
    support:{expired:0,due30:1,current:1,unknown:1}, issues:[] });
});
test('duplicate valid identifiers mark both even when another row field fails; wrong-width row only field count', () => {
  const report = emptyReport();
  Object.assign(report, {totalRows:4,validRows:1,invalidRows:3});
  report.statusCounts.IN_SERVICE = 1;
  report.warranty.current = 1;
  report.support.unknown = 1;
  report.issues = [{row:1,code:'DUPLICATE_ID'},{row:2,code:'DUPLICATE_ID'},
    {row:2,code:'INVALID_NAME'},{row:2,code:'INVALID_STATUS'},{row:3,code:'FIELD_COUNT'}];
  completed(H+'\nD,D,DC,RETIRED,,\nD, ,DC,BAD,,\nD,x,x\nX,Good,DC,IN_SERVICE,2024-04-01,',report);
});
test('field errors, exact blanks, Unicode control policy and raw values not leaked', () => {
  const marker='SYNTHETIC_SENTINEL_NEVER_ECHO';
  const input=H+'\n'+marker.toLowerCase()+',,,,,\n' +
    'B,'+'😀'.repeat(101)+',A\u0085,IN_SERVICE,2023-02-29, \n'+
    'C,نام\u200C,Site\u200D,IN_SERVICE,,';
  const report=emptyReport();
  Object.assign(report,{totalRows:3,validRows:1,invalidRows:2});
  report.statusCounts.IN_SERVICE=1;report.warranty.unknown=1;report.support.unknown=1;
  report.issues=[{row:1,code:'INVALID_ID'},{row:1,code:'INVALID_NAME'},{row:1,code:'INVALID_SITE'},{row:1,code:'INVALID_STATUS'},
    {row:2,code:'INVALID_NAME'},{row:2,code:'INVALID_SITE'},{row:2,code:'INVALID_SUPPORT_DATE'},{row:2,code:'INVALID_WARRANTY_DATE'}];
  completed(input,report);
  const result=run(input);
  assert.ok(!(result.stdout+result.stderr).includes(marker.toLowerCase()));
});
test('Gregorian century years and end of calendar range', () => {
  const report=emptyReport('9999-12-20');
  Object.assign(report,{totalRows:2,validRows:1,invalidRows:1});
  report.statusCounts.RETIRED=1;report.warranty.due30=1;report.support.expired=1;
  report.issues=[{row:2,code:'INVALID_WARRANTY_DATE'}];
  completed(H+'\nA,X,S,RETIRED,9999-12-31,0001-01-01\nB,X,S,RETIRED,1900-02-29,2000-02-29',
    report,['--as-of','9999-12-20']);
});
test('argument validation precedes other failures', () => {
  for (const args of [[],['--as-of'],['--as-of','2024-2-01'],['--as-of','0000-01-01'],
    ['--as-of','2024-02-30'],['--as-of','1900-02-29'],['--as-of',D,'extra'],['--date',D]]) {
    fatal(Buffer.from([0xff]),'ARGUMENT_ERROR',args);
  }
  completed(H,emptyReport('2000-02-29'),['--as-of','2000-02-29']);
});
test('CSV syntax failures not mistaken for field-count or header issues', () => {
  for (const bad of ['\n',H+'\n\n',H+'\r',H+'\nA,"x,y',H+'\nA,x"y,S,IN_SERVICE,,',
    H+'\nA,"x" ,S,IN_SERVICE,,',H+'\nA,"x\ny",S,IN_SERVICE,,',
    H+'\nA,"x\r\ny",S,IN_SERVICE,,',H+'\nA,x,S,IN_SERVICE,\0,']) fatal(bad,'CSV_ERROR');
  fatal(Buffer.concat([Buffer.from(H+'\n'),Buffer.from([0xc3,0x28])]),'CSV_ERROR');
  fatal('bad header\n"broken','CSV_ERROR');
});
test('header and record-count precedence', () => {
  fatal('','HEADER_ERROR');
  fatal('Asset_id,name,site,status,warranty_end,support_end','HEADER_ERROR');
  fatal('bad\n'+'a\n'.repeat(5001),'HEADER_ERROR');
  fatal(H+'\n'+'a\n'.repeat(5001),'LIMIT_ERROR');
  fatal(H+'\n'+'a\n'.repeat(5001)+'"broken','CSV_ERROR');
});
test('inclusive byte cap and fatal UTF-8 precedence after byte cap', () => {
  const prefix=H+'\nA,',suffix=',S,IN_SERVICE,,';
  const atLimit=prefix+'x'.repeat(1024*1024-Buffer.byteLength(prefix+suffix))+suffix;
  assert.equal(Buffer.byteLength(atLimit),1024*1024);
  const report=emptyReport();
  Object.assign(report,{totalRows:1,invalidRows:1});
  report.issues=[{row:1,code:'INVALID_NAME'}];
  completed(atLimit,report);
  fatal(Buffer.concat([Buffer.from(atLimit),Buffer.from([0xff])]),'LIMIT_ERROR');
});
test('inclusive 5000 data records, deterministic three consecutive results', () => {
  const input=H+'\n'+Array.from({length:5000},(_,i)=>'A'+i+',X,S,IN_SERVICE,,').join('\n');
  const report=emptyReport();
  Object.assign(report,{totalRows:5000,validRows:5000});
  report.statusCounts.IN_SERVICE=5000;report.warranty.unknown=5000;report.support.unknown=5000;
  for(let i=0;i<3;i++) completed(input,report);
  fatal(input+'\nZ,X,S,RETIRED,,','LIMIT_ERROR');
});
