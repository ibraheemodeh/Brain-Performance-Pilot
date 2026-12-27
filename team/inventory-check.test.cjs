'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

const CLI = join(__dirname, 'inventory-check.cjs');
const HEADER = 'asset_id,name,site,status,warranty_end,support_end';
const DEFAULT_AS_OF = '2026-12-27';

function invoke(input, args = ['--as-of', DEFAULT_AS_OF]) {
  const child = spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    shell: false,
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

function empty(asOf = DEFAULT_AS_OF) {
  return {
    asOf, totalRows: 0, validRows: 0, invalidRows: 0,
    statusCounts: { IN_SERVICE: 0, OUT_OF_SERVICE: 0, RETIRED: 0 },
    warranty: { expired: 0, due30: 0, current: 0, unknown: 0 },
    support: { expired: 0, due30: 0, current: 0, unknown: 0 },
    issues: [],
  };
}

function csv(rows, ending = '\n') {
  return [HEADER, ...rows].join(ending);
}

function exact(input, expected, args = ['--as-of', expected.asOf]) {
  const actual = invoke(input, args);
  assert.equal(actual.status, expected.invalidRows === 0 ? 0 : 1);
  assert.equal(actual.stderr, '');
  assert.deepEqual(JSON.parse(actual.stdout), expected);
  // Verify fixed output shape includes zeros, not raw fields or extra keys.
  assert.equal(actual.stdout, JSON.stringify(expected) + '\n');
  return actual;
}

function failure(input, code, args) {
  assert.deepEqual(invoke(input, args), { status: 2, stdout: '', stderr: code + '\n' });
}

test('header-only, optional BOM and terminal newline, fixed zero schema', () => {
  for (const input of [HEADER, HEADER + '\n', '\uFEFF' + HEADER + '\r\n']) {
    exact(input, empty());
  }
});

test('mixed line endings, quoted comma, doubled quote, Unicode and all date buckets', () => {
  const asOf = '2000-02-29';
  const input = HEADER + '\r\n' +
    'A1,"مضخة، ""فحص""",S1,IN_SERVICE,2000-02-28,2000-02-29\n' +
    'A2,"Name, with comma",S2,OUT_OF_SERVICE,2000-02-29,2000-03-30\r\n' +
    'A3,设备,S3,RETIRED,2000-03-30,2000-03-31\n' +
    'A4,Name,S4,IN_SERVICE,2000-03-31,\r\n' +
    'A5,Name,S5,OUT_OF_SERVICE,,2000-02-28\r\n';
  const expected = empty(asOf);
  Object.assign(expected, { totalRows: 5, validRows: 5 });
  expected.statusCounts = { IN_SERVICE: 2, OUT_OF_SERVICE: 2, RETIRED: 1 };
  expected.warranty = { expired: 1, due30: 2, current: 1, unknown: 1 };
  expected.support = { expired: 1, due30: 2, current: 1, unknown: 1 };
  exact(input, expected);
});

test('Gregorian validation and year extremes without Date normalization', () => {
  const expected = empty('9999-12-31');
  Object.assign(expected, { totalRows: 5, validRows: 2, invalidRows: 3 });
  expected.statusCounts.IN_SERVICE = 2;
  expected.warranty = { expired: 2, due30: 0, current: 0, unknown: 0 };
  expected.support = { expired: 0, due30: 1, current: 0, unknown: 1 };
  expected.issues = [
    { row: 3, code: 'INVALID_WARRANTY_DATE' },
    { row: 4, code: 'INVALID_SUPPORT_DATE' },
    { row: 4, code: 'INVALID_WARRANTY_DATE' },
    { row: 5, code: 'INVALID_WARRANTY_DATE' },
  ];
  exact(csv([
    'A1,N,S,IN_SERVICE,0001-01-01,9999-12-31',
    'A2,N,S,IN_SERVICE,2000-02-29,',
    'A3,N,S,IN_SERVICE,1900-02-29,',
    'A4,N,S,IN_SERVICE,0000-01-01,9999-02-29',
    'A5,N,S,IN_SERVICE, ,',
  ]), expected);
  const nearStart = empty('0001-01-01');
  Object.assign(nearStart, { totalRows: 1, validRows: 1 });
  nearStart.statusCounts.RETIRED = 1;
  nearStart.warranty.due30 = 1;
  nearStart.support.current = 1;
  exact(csv(['EARLY,N,S,RETIRED,0001-01-31,0001-02-01']), nearStart);
});

test('duplicate counts include invalid six-field rows; wrong count and invalid IDs excluded', () => {
  const expected = empty();
  Object.assign(expected, { totalRows: 6, validRows: 1, invalidRows: 5 });
  expected.statusCounts.RETIRED = 1;
  expected.warranty.unknown = 1;
  expected.support.current = 1;
  expected.issues = [
    { row: 1, code: 'DUPLICATE_ID' },
    { row: 2, code: 'DUPLICATE_ID' },
    { row: 2, code: 'INVALID_NAME' },
    { row: 2, code: 'INVALID_STATUS' },
    { row: 2, code: 'INVALID_WARRANTY_DATE' },
    { row: 3, code: 'FIELD_COUNT' },
    { row: 4, code: 'INVALID_ID' },
    { row: 5, code: 'INVALID_ID' },
  ];
  exact(csv([
    'DUP,Good,S,IN_SERVICE,,',
    'DUP,,S,bad,2026-02-30,',
    'DUP,Good,S,IN_SERVICE,',
    'bad,N,S,IN_SERVICE,,',
    'bad,N,S,IN_SERVICE,,',
    'UNIQUE,N,S,RETIRED,,2027-02-01',
  ]), expected);
});

test('Unicode raw code-point limits, trim emptiness, Cc rejected and Cf retained', () => {
  const expected = empty();
  Object.assign(expected, { totalRows: 7, validRows: 3, invalidRows: 4 });
  expected.statusCounts.IN_SERVICE = 3;
  expected.warranty.unknown = 3;
  expected.support.unknown = 3;
  expected.issues = [
    { row: 2, code: 'INVALID_NAME' },
    { row: 3, code: 'INVALID_NAME' },
    { row: 4, code: 'INVALID_SITE' },
    { row: 6, code: 'INVALID_NAME' },
  ];
  exact(csv([
    'U1,' + '😀'.repeat(100) + ',S,IN_SERVICE,,',
    'U2,' + '😀'.repeat(101) + ',S,IN_SERVICE,,',
    'U3,abc\u0001,S,IN_SERVICE,,',
    'U4,abc,S\tite,IN_SERVICE,,',
    'U5,نام\u200Cمحل,S\u200Dite,IN_SERVICE,,',
    'U6,   ,S,IN_SERVICE,,',
    'U7,' + ' '.repeat(99) + 'X,S,IN_SERVICE,,',
  ]), expected);
});

test('strict ID/status and whitespace dates are not corrected', () => {
  const expected = empty();
  Object.assign(expected, { totalRows: 3, validRows: 1, invalidRows: 2 });
  expected.statusCounts.IN_SERVICE = 1;
  expected.warranty.unknown = 1;
  expected.support.unknown = 1;
  expected.issues = [
    { row: 2, code: 'INVALID_ID' },
    { row: 2, code: 'INVALID_STATUS' },
    { row: 2, code: 'INVALID_SUPPORT_DATE' },
    { row: 3, code: 'INVALID_ID' },
  ];
  exact(csv([
    'A'.repeat(32) + ',Name,Site,IN_SERVICE,,',
    'A'.repeat(33) + ',Name,Site,IN_SERVICE ,, ',
    'TRAIL\u2028,Name,Site,IN_SERVICE,,',
  ]), expected);
});

test('malformed CSV syntax failures and UTF-8 never emit a report', () => {
  const inputs = [
    csv(['X,"unmatched,S,IN_SERVICE,,']),
    csv(['X,plain"quote,S,IN_SERVICE,,']),
    csv(['X,"closed"tail,S,IN_SERVICE,,']),
    csv(['X,"multiline\nfield",S,IN_SERVICE,,']),
    csv(['X,"multiline\r\nfield",S,IN_SERVICE,,']),
    HEADER + '\rX,N,S,IN_SERVICE,,',
    HEADER + '\nX,N,S,IN_SERVICE,,\r',
    csv(['X,N\u0000,S,IN_SERVICE,,']),
    HEADER + '\n\nX,N,S,IN_SERVICE,,',
    HEADER + '\r\n\r\n',
    '\n',
    Buffer.concat([Buffer.from(HEADER + '\nX,'), Buffer.from([0xc0, 0xaf]),
      Buffer.from(',S,IN_SERVICE,,')]),
    Buffer.concat([Buffer.from(HEADER + '\nX,'), Buffer.from([0xf0, 0x9f])]),
  ];
  for (const input of inputs) failure(input, 'CSV_ERROR');
});

test('header exact parsed fields, empty input and syntax precedence', () => {
  failure('', 'HEADER_ERROR');
  failure('\uFEFF', 'HEADER_ERROR');
  failure('asset_id,name,site,status,support_end,warranty_end', 'HEADER_ERROR');
  failure('Asset_id,name,site,status,warranty_end,support_end', 'HEADER_ERROR');
  failure('\uFEFF\uFEFF' + HEADER, 'HEADER_ERROR');
  failure(HEADER + ',extra', 'HEADER_ERROR');
  exact('"asset_id","name","site","status","warranty_end","support_end"', empty());
  failure('bad header\nX,"unterminated', 'CSV_ERROR');
});

test('argument validation precedes reading malformed input', () => {
  const malformed = Buffer.from([0xff]);
  for (const args of [
    [], ['--as-of'], ['--as-of', '2026-2-07'], ['--as-of', '1900-02-29'],
    ['--as-of', '0000-01-01'], ['--as-of', '10000-01-01'],
    ['--as-of', '2026-12-27 '], ['--date', DEFAULT_AS_OF],
    ['--as-of', DEFAULT_AS_OF, 'synthetic.csv'],
  ]) failure(malformed, 'ARGUMENT_ERROR', args);
});

test('raw input byte cap inclusive with BOM, exact cap has ordinary row issue', () => {
  const prefix = '\uFEFF' + HEADER + '\nLONG,';
  const suffix = ',S,IN_SERVICE,,';
  const pad = 1024 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  const input = Buffer.from(prefix + 'x'.repeat(pad) + suffix);
  assert.equal(input.length, 1024 * 1024);
  const expected = empty();
  Object.assign(expected, { totalRows: 1, invalidRows: 1 });
  expected.issues = [{ row: 1, code: 'INVALID_NAME' }];
  exact(input, expected);
  failure(Buffer.concat([input, Buffer.from([0xff])]), 'LIMIT_ERROR');
});

test('record cap inclusive and syntax/header precede overflow', () => {
  const rows = Array.from({ length: 5000 }, (_, i) => 'R' + i + ',N,S,IN_SERVICE,,');
  const input = csv(rows);
  assert.ok(Buffer.byteLength(input) < 1024 * 1024);
  const expected = empty();
  Object.assign(expected, { totalRows: 5000, validRows: 5000 });
  expected.statusCounts.IN_SERVICE = 5000;
  expected.warranty.unknown = 5000;
  expected.support.unknown = 5000;
  exact(input, expected);
  failure(input + '\nR5000,N,S,IN_SERVICE,,', 'LIMIT_ERROR');
  failure(input + '\nR5000,"unclosed', 'CSV_ERROR');
  failure('bad header\n' + rows.concat('R5000,N,S,IN_SERVICE,,').join('\n'), 'HEADER_ERROR');
});

test('raw rejected field sentinel cannot leak; byte-identical report repeated', () => {
  const sentinel = 'SYNTHETIC_PRIVATE_SENTINEL';
  const input = csv(['ID,N,S,' + sentinel + ',,']);
  const expected = empty();
  Object.assign(expected, { totalRows: 1, invalidRows: 1 });
  expected.issues = [{ row: 1, code: 'INVALID_STATUS' }];
  const first = exact(input, expected);
  for (let i = 0; i < 2; i += 1) assert.deepEqual(exact(input, expected), first);
  assert.ok(!first.stdout.includes(sentinel));
  assert.ok(!first.stderr.includes(sentinel));
  failure(csv(['ID,"' + sentinel]), 'CSV_ERROR');
});
