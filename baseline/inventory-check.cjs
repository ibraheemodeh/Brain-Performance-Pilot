'use strict';

const HEADER = ['asset_id', 'name', 'site', 'status', 'warranty_end', 'support_end'];
const STATUS = ['IN_SERVICE', 'OUT_OF_SERVICE', 'RETIRED'];
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 5000;

class ContractError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code) { throw new ContractError(code); }

function ordinal(text) {
  if (typeof text !== 'string' || text.length !== 10 || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text)) return null;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > days[month - 1]) return null;
  const y = year - 1;
  let result = 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + day;
  for (let m = 1; m < month; m++) result += days[m - 1];
  return result;
}

async function readInput() {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of process.stdin) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BYTES) fail('LIMIT_ERROR');
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof ContractError) throw error;
    fail('INPUT_ERROR');
  }
  const bytes = Buffer.concat(chunks, size);
  try {
    // Preserve the BOM for explicit single-prefix removal.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { fail('CSV_ERROR'); }
}

function parseCsv(input) {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const records = [];
  let record = [], field = '', state = 'start', hasPhysicalContent = false;
  function finishField() {
    record.push(field); field = ''; state = 'start';
  }
  function finishRecord() {
    if (!hasPhysicalContent) fail('CSV_ERROR');
    finishField();
    records.push(record);
    record = []; hasPhysicalContent = false;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\0') fail('CSV_ERROR');
    if (c === '\r' || c === '\n') {
      if (state === 'quoted') fail('CSV_ERROR');
      if (c === '\r') {
        if (text[i + 1] !== '\n') fail('CSV_ERROR');
        i++;
      }
      finishRecord();
      continue;
    }
    hasPhysicalContent = true;
    if (state === 'quoted') {
      if (c === '"') state = 'closed';
      else field += c;
      continue;
    }
    if (state === 'closed') {
      if (c === '"') { field += '"'; state = 'quoted'; }
      else if (c === ',') finishField();
      else fail('CSV_ERROR');
      continue;
    }
    if (c === ',') { finishField(); continue; }
    if (c === '"') {
      if (state !== 'start') fail('CSV_ERROR');
      state = 'quoted';
      continue;
    }
    field += c;
    state = 'plain';
  }
  if (state === 'quoted') fail('CSV_ERROR');
  if (hasPhysicalContent) finishRecord();
  return records;
}

function checkId(text) {
  const match = /^[A-Z0-9-]{1,32}$/.exec(text);
  return match !== null && match[0] === text;
}
function checkText(text) {
  return text.trim().length > 0 && [...text].length <= 100 && !/\p{Cc}/u.test(text);
}
function dateBucket(value, asOfOrdinal) {
  if (value === '') return 'unknown';
  const delta = ordinal(value) - asOfOrdinal;
  return delta < 0 ? 'expired' : delta <= 30 ? 'due30' : 'current';
}

function reportFor(records, asOf, asOfOrdinal) {
  if (records.length === 0 || records[0].length !== HEADER.length ||
      !HEADER.every((value, index) => records[0][index] === value)) fail('HEADER_ERROR');
  const rows = records.slice(1);
  if (rows.length > MAX_ROWS) fail('LIMIT_ERROR');

  const idCounts = new Map();
  for (const row of rows) {
    if (row.length === HEADER.length && checkId(row[0])) {
      idCounts.set(row[0], (idCounts.get(row[0]) || 0) + 1);
    }
  }
  const statusCounts = { IN_SERVICE: 0, OUT_OF_SERVICE: 0, RETIRED: 0 };
  const warranty = { expired: 0, due30: 0, current: 0, unknown: 0 };
  const support = { expired: 0, due30: 0, current: 0, unknown: 0 };
  const issues = [];
  let validRows = 0;
  rows.forEach((row, index) => {
    const codes = [];
    if (row.length !== HEADER.length) {
      codes.push('FIELD_COUNT');
    } else {
      const [id, name, site, status, warrantyEnd, supportEnd] = row;
      if (!checkId(id)) codes.push('INVALID_ID');
      else if (idCounts.get(id) > 1) codes.push('DUPLICATE_ID');
      if (!checkText(name)) codes.push('INVALID_NAME');
      if (!checkText(site)) codes.push('INVALID_SITE');
      if (!STATUS.includes(status)) codes.push('INVALID_STATUS');
      if (warrantyEnd !== '' && ordinal(warrantyEnd) === null) codes.push('INVALID_WARRANTY_DATE');
      if (supportEnd !== '' && ordinal(supportEnd) === null) codes.push('INVALID_SUPPORT_DATE');
      if (codes.length === 0) {
        validRows++;
        statusCounts[status]++;
        warranty[dateBucket(warrantyEnd, asOfOrdinal)]++;
        support[dateBucket(supportEnd, asOfOrdinal)]++;
      }
    }
    for (const code of codes.sort()) issues.push({ row: index + 1, code });
  });
  return { asOf, totalRows: rows.length, validRows, invalidRows: rows.length - validRows,
    statusCounts, warranty, support, issues };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--as-of') fail('ARGUMENT_ERROR');
  const asOfOrdinal = ordinal(args[1]);
  if (asOfOrdinal === null) fail('ARGUMENT_ERROR');
  const input = await readInput();
  const records = parseCsv(input);
  const report = reportFor(records, args[1], asOfOrdinal);
  process.stdout.write(JSON.stringify(report) + '\n');
  process.exitCode = report.issues.length === 0 ? 0 : 1;
}

main().catch(error => {
  const allowed = ['ARGUMENT_ERROR', 'HEADER_ERROR', 'CSV_ERROR', 'LIMIT_ERROR', 'INPUT_ERROR'];
  const code = error instanceof ContractError && allowed.includes(error.code) ? error.code : 'INPUT_ERROR';
  process.stderr.write(code + '\n');
  process.exitCode = 2;
});
