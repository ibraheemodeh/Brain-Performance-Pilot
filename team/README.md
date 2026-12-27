# Synthetic maintenance inventory checker

Private Brian engineering pilot. This standalone Node CLI accepts **synthetic inventory only**. It performs no network access, file-path input, persistence, shell execution or external service calls. It has no package dependencies.

## Usage

From the candidate directory, on the pinned Node runner:

```sh
node inventory-check.cjs --as-of 2026-12-27 < synthetic-inventory.csv
node --test inventory-check.test.cjs
```

The shell redirection supplies stdin; the utility itself does not open CSV paths. The date is required and is not taken from the clock. No extra arguments are accepted. The test file launches separate Node processes directly without a shell.

## Input and validation

Header (exact parsed field names and order):

```csv
asset_id,name,site,status,warranty_end,support_end
EXAMPLE-1,Synthetic pump,QA Site,IN_SERVICE,2026-12-27,
```

Strict UTF-8 (one optional leading BOM); maximum 1,048,576 bytes inclusive and 5,000 data records inclusive, excluding header. LF and CRLF may be mixed, and a final line ending is optional. Quoted fields may contain commas and doubled quotes; no embedded line breaks, loose quotes, trailing characters after a quote, lone CR, NUL or blank records. Header-only is valid, empty input is not.

IDs are 1–32 ASCII uppercase letters, digits or hyphens. Name/site must not be empty after trim; maximum 100 raw Unicode code points, no Unicode Cc controls. Cf characters are retained. Status must be one of `IN_SERVICE`, `OUT_OF_SERVICE`, `RETIRED`. Warranty/support dates are either empty or exact valid Gregorian `YYYY-MM-DD` from year 0001 through 9999. Values are not silently corrected. A valid ID duplicated among six-field records marks all such records, even if one has other errors. A wrong field count receives only `FIELD_COUNT`.

## Output and errors

Stdout is one deterministic JSON object plus LF for a completed report. It contains `asOf,totalRows,validRows,invalidRows,statusCounts,warranty,support,issues`. Each status and date bucket exists even when zero. Date buckets are expired (before as-of), due30 (as-of through +30 inclusive), current (after +30), or unknown (empty). Invalid rows do not contribute to counts. Issues contain only 1-based data row and code, sorted by row and lexicographic code.

Row codes: `FIELD_COUNT`, `INVALID_ID`, `INVALID_NAME`, `INVALID_SITE`, `INVALID_STATUS`, `INVALID_WARRANTY_DATE`, `INVALID_SUPPORT_DATE`, `DUPLICATE_ID`.

Exit 0: completed with no issues. Exit 1: completed with row issues. Exit 2: stdout empty, fixed one-line stderr code, in precedence order: argument validation (`ARGUMENT_ERROR`); input read/byte cap (`INPUT_ERROR` or `LIMIT_ERROR`); UTF-8/CSV syntax (`CSV_ERROR`); header (`HEADER_ERROR`); data record cap (`LIMIT_ERROR`). Row values, filenames and environment data are not echoed.

## Verification boundaries

The public tests are small independently inspectable synthetic fixtures, not the private benchmark oracle. Candidate source, test and README are frozen before independent holdout release. CI must record actual pinned Node version, source hash, test/exit counts, holdout hash and timing separately. No execution, pass result, deployment, commercial readiness or autonomous AI claim is made by this document.
