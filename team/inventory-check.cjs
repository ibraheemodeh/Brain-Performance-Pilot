'use strict';

// Standalone synthetic inventory validator. Only argv, stdin, stdout and stderr.
const { TextDecoder } = require('node:util');

const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 5000;
const HEADER = ['asset_id', 'name', 'site', 'status', 'warranty_end', 'support_end'];
const STATUSES = new Set(['IN_SERVICE', 'OUT_OF_SERVICE', 'RETIRED']);

class InputFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new InputFailure(code);
}

// Calendar days in the proleptic Gregorian calendar, including years 0001–0099.
function dayOrdinal(value) {
  if (typeof value !== 'string' || value.length !== 10) return null;
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > monthLengths[month - 1]) return null;
  const past = year - 1;
  const beforeYear = past * 365 + Math.floor(past / 4) - Math.floor(past / 100) + Math.floor(past / 400);
  const offsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  return beforeYear + offsets[month - 1] + (leap && month > 2 ? 1 : 0) + day;
}

async function readStdin() {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > MAX_BYTES) fail('LIMIT_ERROR');
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof InputFailure) throw error;
    fail('INPUT_ERROR');
  }
  return Buffer.concat(chunks, bytes);
}

function decodeUtf8(bytes) {
  let text;
  try {
    // ignoreBOM=true preserves BOMs in the decoded string. Remove exactly one ourselves.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('CSV_ERROR');
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

// Parse the entire bounded file before applying header/record limits so syntax
// failures have the stated precedence. Retain only header + first 5,000 rows,
// and at most seven fields per row (seven means wrong field count).
function parseCsv(text) {
  if (text.includes('\0')) fail('CSV_ERROR');
  const rows = [];
  let records = 0;
  let fields = [];
  let value = '';
  let state = 'START';
  let recordHasInput = false;

  function endField() {
    if (fields.length < 7) fields.push(value);
    value = '';
    state = 'START';
  }

  function endRecord() {
    if (!recordHasInput) fail('CSV_ERROR');
    endField();
    records += 1;
    if (records <= MAX_ROWS + 1) rows.push(fields);
    fields = [];
    recordHasInput = false;
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (char === '\r' || char === '\n') {
      if (state === 'QUOTED') fail('CSV_ERROR');
      if (char === '\r') {
        if (text[index + 1] !== '\n') fail('CSV_ERROR');
        index += 1;
      }
      endRecord();
      continue;
    }

    recordHasInput = true;
    if (state === 'QUOTED') {
      if (char === '"') state = 'AFTER_QUOTE';
      else value += char;
    } else if (state === 'AFTER_QUOTE') {
      if (char === '"') {
        value += '"';
        state = 'QUOTED';
      } else if (char === ',') {
        endField();
      } else {
        fail('CSV_ERROR');
      }
    } else if (char === ',') {
      endField();
    } else if (char === '"') {
      if (state !== 'START') fail('CSV_ERROR');
      state = 'QUOTED';
    } else {
      value += char;
      state = 'PLAIN';
    }
  }

  if (state === 'QUOTED') fail('CSV_ERROR');
  if (recordHasInput) endRecord();

  if (records === 0 || rows[0].length !== HEADER.length ||
      HEADER.some((field, index) => rows[0][index] !== field)) {
    fail('HEADER_ERROR');
  }
  if (records - 1 > MAX_ROWS) fail('LIMIT_ERROR');
  return rows.slice(1);
}

function validId(id) {
  return id.length >= 1 && id.length <= 32 && !/[^A-Z0-9-]/.test(id);
}

function validText(text) {
  if (text.trim().length === 0 || /\p{Cc}/u.test(text)) return false;
  let points = 0;
  for (const char of text) {
    points += 1;
    if (points > 100) return false;
  }
  return true;
}

function buckets() {
  return { expired: 0, due30: 0, current: 0, unknown: 0 };
}

function countDate(target, value, ordinal, asOfOrdinal) {
  if (value === '') {
    target.unknown += 1;
    return;
  }
  const difference = ordinal - asOfOrdinal;
  if (difference < 0) target.expired += 1;
  else if (difference <= 30) target.due30 += 1;
  else target.current += 1;
}

function report(rows, asOf, asOfOrdinal) {
  const occurrences = new Map();
  for (const fields of rows) {
    if (fields.length === 6 && validId(fields[0])) {
      occurrences.set(fields[0], (occurrences.get(fields[0]) || 0) + 1);
    }
  }

  const result = {
    asOf,
    totalRows: rows.length,
    validRows: 0,
    invalidRows: 0,
    statusCounts: { IN_SERVICE: 0, OUT_OF_SERVICE: 0, RETIRED: 0 },
    warranty: buckets(),
    support: buckets(),
    issues: [],
  };

  rows.forEach((fields, index) => {
    const codes = [];
    if (fields.length !== 6) {
      codes.push('FIELD_COUNT');
    } else {
      const [id, name, site, status, warranty, support] = fields;
      const warrantyDay = warranty === '' ? null : dayOrdinal(warranty);
      const supportDay = support === '' ? null : dayOrdinal(support);
      if (!validId(id)) codes.push('INVALID_ID');
      else if (occurrences.get(id) > 1) codes.push('DUPLICATE_ID');
      if (!validText(name)) codes.push('INVALID_NAME');
      if (!validText(site)) codes.push('INVALID_SITE');
      if (!STATUSES.has(status)) codes.push('INVALID_STATUS');
      if (warranty !== '' && warrantyDay === null) codes.push('INVALID_WARRANTY_DATE');
      if (support !== '' && supportDay === null) codes.push('INVALID_SUPPORT_DATE');

      if (codes.length === 0) {
        result.statusCounts[status] += 1;
        countDate(result.warranty, warranty, warrantyDay, asOfOrdinal);
        countDate(result.support, support, supportDay, asOfOrdinal);
      }
    }

    if (codes.length > 0) {
      result.invalidRows += 1;
      for (const code of codes.sort()) result.issues.push({ row: index + 1, code });
    } else {
      result.validRows += 1;
    }
  });
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--as-of') fail('ARGUMENT_ERROR');
  const asOf = args[1];
  const asOfOrdinal = dayOrdinal(asOf);
  if (asOfOrdinal === null) fail('ARGUMENT_ERROR');

  const rows = parseCsv(decodeUtf8(await readStdin()));
  const output = report(rows, asOf, asOfOrdinal);
  process.stdout.write(JSON.stringify(output) + '\n');
  process.exitCode = output.invalidRows === 0 ? 0 : 1;
}

main().catch((error) => {
  // No error object, rejected input, filename or environment value is printed.
  process.stderr.write((error instanceof InputFailure ? error.code : 'INPUT_ERROR') + '\n');
  process.exitCode = 2;
});
