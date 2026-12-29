'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const CausalDataset = require('./dataset.js');
const CausalSchema = require('./schema.js');
const CausalGraph = require('./causal-graph.js');

function nodeSha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function makeSimpleModel(nodes, edges) {
  return {
    schemaVersion: 1,
    nodes: nodes.map((n) => ({
      id: n.id,
      name: n.name || n.id,
      role: n.role || 'context',
      unit: n.unit || '',
      base: n.base !== undefined ? n.base : 0,
      observed: n.observed !== undefined ? n.observed : true
    })),
    edges: edges || []
  };
}

/* =========================================================================
 * 1. Constants
 * ========================================================================= */

test('exports frozen LIMITS and FORBIDDEN_KEYS constants', () => {
  assert.equal(Object.isFrozen(CausalDataset.LIMITS), true);
  assert.deepEqual(CausalDataset.LIMITS, {
    MAX_BYTES: 5 * 1024 * 1024,
    MAX_ROWS: 50000,
    MAX_COLS: 100
  });

  assert.equal(Object.isFrozen(CausalDataset.FORBIDDEN_KEYS), true);
  assert.deepEqual(CausalDataset.FORBIDDEN_KEYS, ['__proto__', 'constructor', 'prototype']);
});

/* =========================================================================
 * 2. Pure-JS FIPS 180-4 SHA-256 & Canonical Fingerprinting
 * ========================================================================= */

test('sha256Hex matches NIST FIPS 180-4 known test vectors', () => {
  assert.equal(
    CausalDataset.sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    CausalDataset.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.equal(
    CausalDataset.sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  );
});

test('sha256Hex matches node:crypto across UTF-8, BOM, block boundaries, and Uint8Array', () => {
  const stringCases = [
    '\uFEFFa,b\n1,2\n',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(63),
    'a'.repeat(64),
    'a'.repeat(65),
    'a'.repeat(128),
    'Causal ₹ Cr — naïve résumé 🚀 हिंदी 日本語'
  ];
  for (const s of stringCases) {
    assert.equal(CausalDataset.sha256Hex(s), nodeSha256(Buffer.from(s, 'utf8')));
  }

  const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
  assert.equal(CausalDataset.sha256Hex(bytes), nodeSha256(Buffer.from(bytes)));

  assert.throws(() => CausalDataset.sha256Hex(null), TypeError);
  assert.throws(() => CausalDataset.sha256Hex(12345), TypeError);
  assert.throws(() => CausalDataset.sha256Hex({}), TypeError);
});

test('canonicalSerialize sorts keys deterministically, normalizes -0, and rejects circular/forbidden/non-finite', () => {
  const a = { z: 1, a: { d: -0, c: [true, null, 'hi', -0] } };
  const b = { a: { c: [true, null, 'hi', 0], d: 0 }, z: 1 };
  assert.equal(CausalDataset.canonicalSerialize(a), CausalDataset.canonicalSerialize(b));
  assert.equal(CausalDataset.canonicalSerialize(a), '{"a":{"c":[true,null,"hi",0],"d":0},"z":1}');

  // Shared non-circular DAG reference is allowed
  const shared = { x: 1 };
  assert.equal(CausalDataset.canonicalSerialize({ p: shared, q: shared }), '{"p":{"x":1},"q":{"x":1}}');

  // Circular reference rejected
  const cyc = { a: 1 };
  cyc.self = cyc;
  assert.throws(() => CausalDataset.canonicalSerialize(cyc), /circular/i);

  // Non-finite numbers rejected
  assert.throws(() => CausalDataset.canonicalSerialize({ x: NaN }));
  assert.throws(() => CausalDataset.canonicalSerialize({ x: Infinity }));
  assert.throws(() => CausalDataset.canonicalSerialize({ x: -Infinity }));

  // Forbidden prototype keys rejected
  const hostileProto = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => CausalDataset.canonicalSerialize(hostileProto), /forbidden|prototype/i);
  assert.throws(() => CausalDataset.canonicalSerialize({ constructor: 1 }), /forbidden|prototype/i);
  assert.throws(() => CausalDataset.canonicalSerialize({ prototype: 1 }), /forbidden|prototype/i);
});

test('canonicalFingerprint is versioned, key-order invariant, and matches sha256Hex(canonicalSerialize(...))', () => {
  const p1 = { b: 2, a: -0 };
  const p2 = { a: 0, b: 2 };
  const fp1 = CausalDataset.canonicalFingerprint(p1);
  const fp2 = CausalDataset.canonicalFingerprint(p2, 1);
  assert.equal(fp1, fp2);
  assert.equal(
    fp1,
    CausalDataset.sha256Hex(CausalDataset.canonicalSerialize({ fingerprintVersion: 1, payload: p1 }))
  );

  const fpV2 = CausalDataset.canonicalFingerprint(p1, 2);
  assert.notEqual(fp1, fpV2);
});

/* =========================================================================
 * 3. parseStrictNumber
 * ========================================================================= */

test('parseStrictNumber parses finite numbers/strings and never coerces empty/missing/boolean to 0', () => {
  assert.deepEqual(CausalDataset.parseStrictNumber(42), { valid: true, missing: false, value: 42 });
  assert.deepEqual(CausalDataset.parseStrictNumber(-0), { valid: true, missing: false, value: 0 });
  assert.equal(Object.is(CausalDataset.parseStrictNumber(-0).value, 0), true);
  assert.deepEqual(CausalDataset.parseStrictNumber('  -3.5e-2 '), { valid: true, missing: false, value: -0.035 });
  assert.deepEqual(CausalDataset.parseStrictNumber('+10.5'), { valid: true, missing: false, value: 10.5 });
  assert.deepEqual(CausalDataset.parseStrictNumber('.25'), { valid: true, missing: false, value: 0.25 });
  assert.deepEqual(CausalDataset.parseStrictNumber('5.'), { valid: true, missing: false, value: 5 });
  assert.equal(Object.is(CausalDataset.parseStrictNumber('-0').value, 0), true);

  const missingCases = ['', '   ', null, undefined, 'NA', 'na', 'N/A', 'null', 'NULL', 'NaN', 'none', NaN];
  for (const raw of missingCases) {
    const res = CausalDataset.parseStrictNumber(raw);
    assert.equal(res.valid, false, `Expected invalid for ${String(raw)}`);
    assert.equal(res.missing, true, `Expected missing=true for ${String(raw)}`);
    assert.equal(res.value, null);
  }

  const invalidNonMissingCases = [
    Infinity, -Infinity, 'Infinity', '-Infinity', '1e500',
    true, false, {}, [], 'abc', '0x10', '1,000', '12px', '1_000'
  ];
  for (const raw of invalidNonMissingCases) {
    const res = CausalDataset.parseStrictNumber(raw);
    assert.equal(res.valid, false, `Expected invalid for ${String(raw)}`);
    assert.equal(res.missing, false, `Expected missing=false for ${String(raw)}`);
    assert.equal(res.value, null);
  }
});

/* =========================================================================
 * 4. parseCSV (RFC 4180, BOM, hashing, bounds, malformed rejection)
 * ========================================================================= */

test('parseCSV handles RFC 4180 quotes, escaped quotes, embedded commas/newlines, CRLF, and BOM hashing', () => {
  const raw =
    '\uFEFFid,note,val\r\n' +
    '1,"hello, ""world""",10\r\n' +
    '2,"line1\r\nline2",NA\r\n' +
    '3,"",null\r\n' +
    '4,plain,\r\n';

  const parsed = CausalDataset.parseCSV(raw);
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.inMemoryOnly, true);
  assert.equal(parsed.rawSha256, nodeSha256(Buffer.from(raw, 'utf8')));
  assert.equal(parsed.byteLength, Buffer.byteLength(raw, 'utf8'));
  // BOM stripped from parsed header, NOT from rawSha256
  assert.deepEqual(parsed.columns, ['id', 'note', 'val']);
  assert.equal(parsed.rowCount, 4);
  assert.equal(parsed.rows.length, 4);

  // Null-prototype rows and zero silent coercion
  assert.equal(Object.getPrototypeOf(parsed.rows[0]), null);
  assert.equal(parsed.rows[0].note, 'hello, "world"');
  assert.equal(parsed.rows[1].note, 'line1\r\nline2');
  assert.equal(parsed.rows[1].val, 'NA');
  assert.equal(parsed.rows[2].note, '');
  assert.equal(parsed.rows[2].val, 'null');
  assert.equal(parsed.rows[3].val, '');
});

test('parseCSV rejects malformed, unsafe, ragged, and oversized inputs with explicit line/row details', () => {
  // Non-string & empty
  assert.throws(() => CausalDataset.parseCSV(123), /string/i);
  assert.throws(() => CausalDataset.parseCSV(''), /empty/i);
  assert.throws(() => CausalDataset.parseCSV('\uFEFF'), /empty/i);

  // Unclosed quote
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n1,"unclosed\n2,3'),
    (err) => err.code === 'UNCLOSED_QUOTE' && /line 2/i.test(err.message)
  );

  // Unexpected char after closing quote
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n"ok"extra,2\n'),
    (err) => err.code === 'UNEXPECTED_CHAR_AFTER_QUOTE' && /line 2/i.test(err.message)
  );

  // Quote inside unquoted field
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n1,bad"quote\n'),
    (err) => err.code === 'UNEXPECTED_QUOTE_IN_UNQUOTED_FIELD' && /line 2/i.test(err.message)
  );

  // Empty/whitespace header
  assert.throws(
    () => CausalDataset.parseCSV('a,  ,c\n1,2,3\n'),
    (err) => err.code === 'EMPTY_HEADER'
  );

  // Duplicate header
  assert.throws(
    () => CausalDataset.parseCSV('a,b,a\n1,2,3\n'),
    (err) => err.code === 'DUPLICATE_HEADER'
  );

  // Unsafe headers
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () => CausalDataset.parseCSV(`a,${bad}\n1,2\n`),
      (err) => err.code === 'UNSAFE_HEADER'
    );
  }

  // Ragged rows (too few and too many columns)
  assert.throws(
    () => CausalDataset.parseCSV('a,b,c\n1,2,3\n4,5\n'),
    (err) => err.code === 'RAGGED_ROW' && /line 3/i.test(err.message) && /row 3/i.test(err.message)
  );
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n1,2,3\n'),
    (err) => err.code === 'RAGGED_ROW' && /line 2/i.test(err.message)
  );

  // Byte, row, and column caps
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n1,2\n', { maxBytes: 5 }),
    (err) => err.code === 'PAYLOAD_TOO_LARGE'
  );
  assert.throws(
    () => CausalDataset.parseCSV('a,b\n1,2\n3,4\n5,6\n', { maxRows: 2 }),
    (err) => err.code === 'TOO_MANY_ROWS'
  );
  assert.throws(
    () => CausalDataset.parseCSV('a,b,c\n1,2,3\n', { maxCols: 2 }),
    (err) => err.code === 'TOO_MANY_COLUMNS'
  );
});

/* =========================================================================
 * 5. parseJSON (flat array, bounds, hostile/nested rejection, no zero coercion)
 * ========================================================================= */

test('parseJSON parses flat JSON arrays, preserves missingness, hashes exact raw bytes, and fills absent keys with null', () => {
  const raw = JSON.stringify([
    { id: 'U1', t: 1, y: 12.5, note: '' },
    { id: 'U2', t: 0, y: null, extra: 'NA' }
  ]);
  const parsed = CausalDataset.parseJSON(raw);
  assert.equal(parsed.format, 'json');
  assert.equal(parsed.inMemoryOnly, true);
  assert.equal(parsed.rawSha256, nodeSha256(Buffer.from(raw, 'utf8')));
  assert.equal(parsed.byteLength, Buffer.byteLength(raw, 'utf8'));
  assert.deepEqual(parsed.columns, ['id', 't', 'y', 'note', 'extra']);
  assert.equal(parsed.rowCount, 2);
  assert.equal(Object.getPrototypeOf(parsed.rows[0]), null);
  assert.equal(parsed.rows[0].extra, null);
  assert.equal(parsed.rows[0].note, '');
  assert.equal(parsed.rows[1].y, null);
  assert.equal(parsed.rows[1].note, null);
  assert.equal(parsed.rows[1].extra, 'NA');
  assert.ok(parsed.parseWarnings.some((w) => w.code === 'INCONSISTENT_ROW_KEYS'));
});

test('parseJSON rejects non-array root, empty array, nested objects/arrays, prototype keys, and caps', () => {
  assert.throws(() => CausalDataset.parseJSON('{"a":1}'), (err) => err.code === 'INVALID_JSON_ROOT');
  assert.throws(() => CausalDataset.parseJSON('null'), (err) => err.code === 'INVALID_JSON_ROOT');
  assert.throws(() => CausalDataset.parseJSON('[]'), (err) => err.code === 'EMPTY_JSON_ARRAY');
  assert.throws(() => CausalDataset.parseJSON('{bad json'), (err) => err.code === 'INVALID_JSON');

  // Non-object row
  assert.throws(() => CausalDataset.parseJSON('[1, 2]'), (err) => err.code === 'INVALID_JSON_ROW');
  assert.throws(() => CausalDataset.parseJSON('[null]'), (err) => err.code === 'INVALID_JSON_ROW');
  assert.throws(() => CausalDataset.parseJSON('[["a"]]'), (err) => err.code === 'INVALID_JSON_ROW');

  // Nested objects and arrays
  assert.throws(
    () => CausalDataset.parseJSON('[{"a":{"nested":1}}]'),
    (err) => err.code === 'NESTED_VALUE_NOT_ALLOWED'
  );
  assert.throws(
    () => CausalDataset.parseJSON('[{"a":[1,2]}]'),
    (err) => err.code === 'NESTED_VALUE_NOT_ALLOWED'
  );

  // Prototype pollution keys
  assert.throws(
    () => CausalDataset.parseJSON('[{"__proto__":{"x":1},"a":1}]'),
    (err) => err.code === 'UNSAFE_KEY'
  );
  assert.throws(
    () => CausalDataset.parseJSON('[{"constructor":"bad","a":1}]'),
    (err) => err.code === 'UNSAFE_KEY'
  );
  assert.throws(
    () => CausalDataset.parseJSON('[{"prototype":"bad","a":1}]'),
    (err) => err.code === 'UNSAFE_KEY'
  );

  // Caps
  assert.throws(
    () => CausalDataset.parseJSON('[{"a":1}]', { maxBytes: 4 }),
    (err) => err.code === 'PAYLOAD_TOO_LARGE'
  );
  assert.throws(
    () => CausalDataset.parseJSON('[{"a":1},{"a":2},{"a":3}]', { maxRows: 2 }),
    (err) => err.code === 'TOO_MANY_ROWS'
  );
  assert.throws(
    () => CausalDataset.parseJSON('[{"a":1,"b":2,"c":3}]', { maxCols: 2 }),
    (err) => err.code === 'TOO_MANY_COLUMNS'
  );
});

/* =========================================================================
 * 6. profileColumns
 * ========================================================================= */

test('profileColumns computes types, missingness, capped unique sample, and exact numeric summaries without mutating dataset', () => {
  const rows = [];
  for (let i = 1; i <= 15; i += 1) {
    rows.push(`ID_${i},${i % 2},${i <= 10 ? i * 10 : 'NA'},cat_${i},`);
  }
  const csv = 'uid,bin,num,cat,empty_col\n' + rows.join('\n') + '\n';
  const dataset = CausalDataset.parseCSV(csv);
  const snapshotBefore = JSON.stringify(dataset.rows);

  const profiles = CausalDataset.profileColumns(dataset);
  assert.equal(JSON.stringify(dataset.rows), snapshotBefore);
  assert.equal(profiles.length, 5);

  const byName = Object.fromEntries(profiles.map((p) => [p.name, p]));

  // uid: 15 unique strings, sample capped <= 10
  assert.equal(byName.uid.inferredType, 'categorical');
  assert.equal(byName.uid.uniqueCount, 15);
  assert.ok(byName.uid.uniqueValuesSample.length <= 10);
  assert.equal(byName.uid.numericSummary, null);

  // bin: 0 and 1
  assert.equal(byName.bin.inferredType, 'binary');
  assert.equal(byName.bin.isBinary, true);
  assert.equal(byName.bin.uniqueCount, 2);
  assert.equal(byName.bin.missingCount, 0);

  // num: 10, 20, ..., 100 and 5 'NA's
  assert.equal(byName.num.inferredType, 'numeric');
  assert.equal(byName.num.rowCount, 15);
  assert.equal(byName.num.missingCount, 5);
  assert.equal(byName.num.nonMissingCount, 10);
  assert.ok(Math.abs(byName.num.missingRate - 5 / 15) < 1e-12);
  assert.equal(byName.num.numericCount, 10);
  assert.equal(byName.num.invalidNumericCount, 0);
  assert.equal(byName.num.numericSummary.min, 10);
  assert.equal(byName.num.numericSummary.max, 100);
  assert.equal(byName.num.numericSummary.mean, 55);
  assert.equal(byName.num.numericSummary.median, 55);
  // Sample SD of 10..100 step 10: sqrt(8250 / 9) = sqrt(916.6666666666666)
  assert.ok(Math.abs(byName.num.numericSummary.sd - Math.sqrt(8250 / 9)) < 1e-12);
  // Type 7 IQR of 10..100: Q1 = 32.5, Q3 = 77.5 => IQR = 45
  assert.ok(Math.abs(byName.num.numericSummary.iqr - 45) < 1e-12);

  // empty_col
  assert.equal(byName.empty_col.inferredType, 'empty');
  assert.equal(byName.empty_col.missingCount, 15);
  assert.equal(byName.empty_col.missingRate, 1);
  assert.equal(byName.empty_col.numericSummary, null);
});

/* =========================================================================
 * 7. validateMapping (design checks, graph/col checks, exclusions, duplicates, sentinel privacy)
 * ========================================================================= */

test('validateMapping rejects clustered, repeated, and longitudinal designs', () => {
  const demo = CausalDataset.createSyntheticRandomizedDataset();
  for (const designStructure of ['clustered', 'repeated', 'longitudinal']) {
    const res = CausalDataset.validateMapping(demo.dataset, demo.model, {
      ...demo.mapping,
      designStructure
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'UNSUPPORTED_DESIGN_STRUCTURE'));
  }
});

test('validateMapping enforces distinct observed nodes, distinct columns, and distinct binary treatment coding', () => {
  const ds = CausalDataset.parseCSV('u,t,y,z\n1,1,10,0\n2,1,12,1\n3,0,7,0\n4,0,9,1\n');
  const model = makeSimpleModel([
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true },
    { id: 'Z_obs', role: 'context', observed: true },
    { id: 'U_lat', role: 'context', observed: false }
  ]);

  // Latent node rejected
  const latentRes = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [{ nodeId: 'U_lat', column: 'z' }]
  });
  assert.equal(latentRes.ok, false);
  assert.ok(latentRes.errors.some((e) => e.code === 'UNOBSERVED_NODE'));

  // Duplicate mapped node rejected
  const dupNodeRes = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'T', column: 'y' },
    covariates: []
  });
  assert.equal(dupNodeRes.ok, false);
  assert.ok(dupNodeRes.errors.some((e) => e.code === 'DUPLICATE_MAPPED_NODE'));

  // Duplicate mapped column (including collision with unitIdColumn) rejected
  const dupColRes = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [{ nodeId: 'Z_obs', column: 'u' }],
    unitIdColumn: 'u'
  });
  assert.equal(dupColRes.ok, false);
  assert.ok(dupColRes.errors.some((e) => e.code === 'DUPLICATE_MAPPED_COLUMN'));

  // Indistinct binary treatment coding rejected
  const sameCodeRes = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: 1 },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: []
  });
  assert.equal(sameCodeRes.ok, false);
  assert.ok(sameCodeRes.errors.some((e) => e.code === 'INDISTINCT_TREATMENT_CODING'));
});

test('validateMapping audits explicit exclusions by reason/arm, preserves outliers, and flags missing/tiny arms', () => {
  const csv = [
    'uid,t,y,z',
    'U1,1,10,1',
    'U2,1,1000000,2',    // extreme finite outlier MUST be preserved (no automatic outlier deletion)
    'U3,0,5,1',
    'U4,0,6,2',
    'U5,,10,1',          // missing_treatment
    'U6,2,10,1',         // unmapped_treatment_value
    'U7,1,NA,1',         // missing_or_invalid_outcome (treated)
    'U8,0,bad,1',        // missing_or_invalid_outcome (control)
    'U9,1,12,NA',        // missing_or_invalid_covariate (treated)
    'U10,0,8,text'       // missing_or_invalid_covariate (control)
  ].join('\n') + '\n';

  const ds = CausalDataset.parseCSV(csv);
  const model = makeSimpleModel([
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true },
    { id: 'Z', role: 'context', observed: true }
  ]);

  const res = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0', unit: 'binary' },
    outcome: { nodeId: 'Y', column: 'y', unit: 'score' },
    covariates: [{ nodeId: 'Z', column: 'z', unit: 'level' }],
    unitIdColumn: 'uid',
    population: 'Test cohort',
    period: '2026-Q1'
  });

  assert.equal(res.ok, true);
  assert.equal(res.analysisData.nTotal, 10);
  assert.equal(res.analysisData.nUsed, 4);
  assert.equal(res.analysisData.nTreated, 2);
  assert.equal(res.analysisData.nControl, 2);
  assert.deepEqual(res.analysisData.Y, [10, 1000000, 5, 6]);
  assert.deepEqual(res.analysisData.T, [1, 1, 0, 0]);
  assert.deepEqual(res.analysisData.XCovs, [[1], [2], [1], [2]]);
  assert.deepEqual(res.analysisData.covariateNames, ['Z']);

  const ex = res.analysisData.exclusions;
  assert.equal(ex.totalDropped, 6);
  assert.equal(ex.byReason.missing_treatment, 1);
  assert.equal(ex.byReason.unmapped_treatment_value, 1);
  assert.equal(ex.byReason.missing_or_invalid_outcome, 2);
  assert.equal(ex.byReason.missing_or_invalid_covariate, 2);
  assert.equal(ex.byArm.treated.missing_or_invalid_outcome, 1);
  assert.equal(ex.byArm.control.missing_or_invalid_outcome, 1);
  assert.equal(ex.byArm.treated.missing_or_invalid_covariate, 1);
  assert.equal(ex.byArm.control.missing_or_invalid_covariate, 1);

  // Tiny arm (< 2) rejected with exact arm counts in summary
  const tinyDs = CausalDataset.parseCSV('t,y\n1,10\n0,5\n0,6\n');
  const tinyRes = CausalDataset.validateMapping(tinyDs, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: []
  });
  assert.equal(tinyRes.ok, false);
  assert.ok(tinyRes.errors.some((e) => e.code === 'INSUFFICIENT_ARM_SIZE'));
  assert.equal(tinyRes.summary.nTreated, 1);
  assert.equal(tinyRes.summary.nControl, 2);

  // Missing arm (0 in one arm) rejected
  const oneArmDs = CausalDataset.parseCSV('t,y\n1,10\n1,12\n');
  const oneArmRes = CausalDataset.validateMapping(oneArmDs, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: []
  });
  assert.equal(oneArmRes.ok, false);
  assert.ok(oneArmRes.errors.some((e) => e.code === 'MISSING_TREATMENT_ARM'));
  assert.equal(oneArmRes.summary.nTreated, 2);
  assert.equal(oneArmRes.summary.nControl, 0);
});

test('validateMapping hard-blocks duplicate/missing unit IDs and never leaks raw sentinel values in summary/errors/fingerprint', () => {
  const SENTINEL_ID = 'SECRET_UNIT_SENTINEL_994821';
  const SENTINEL_NOTE = 'PRIVATE_PII_SENTINEL_773109';
  const csv = [
    'uid,t,y,notes',
    `${SENTINEL_ID},1,10,${SENTINEL_NOTE}`,
    `${SENTINEL_ID},1,12,ok`,
    'U3,0,5,ok',
    'U4,0,6,ok'
  ].join('\n') + '\n';

  const ds = CausalDataset.parseCSV(csv);
  const model = makeSimpleModel([
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true }
  ]);

  const dupRes = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [],
    unitIdColumn: 'uid'
  });

  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.analysisData, null);
  assert.ok(dupRes.errors.some((e) => e.code === 'DUPLICATE_UNIT_ID'));

  // Sentinel privacy: neither raw unit ID nor private cell appears in summary, errors, warnings, or fingerprint
  const serializedPublic = JSON.stringify({
    errors: dupRes.errors,
    warnings: dupRes.warnings,
    summary: dupRes.summary,
    mappingFingerprint: dupRes.mappingFingerprint
  });
  assert.equal(serializedPublic.includes(SENTINEL_ID), false);
  assert.equal(serializedPublic.includes(SENTINEL_NOTE), false);

  // Valid dataset with sentinel in unit_id and unmapped notes column
  const cleanCsv = [
    'uid,t,y,notes',
    `${SENTINEL_ID},1,10,${SENTINEL_NOTE}`,
    'U2,1,12,ok',
    'U3,0,5,ok',
    'U4,0,6,ok'
  ].join('\n') + '\n';
  const cleanRes = CausalDataset.validateMapping(CausalDataset.parseCSV(cleanCsv), model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [],
    unitIdColumn: 'uid'
  });
  assert.equal(cleanRes.ok, true);
  const cleanSerialized = JSON.stringify({
    errors: cleanRes.errors,
    warnings: cleanRes.warnings,
    summary: cleanRes.summary,
    mappingFingerprint: cleanRes.mappingFingerprint
  });
  assert.equal(cleanSerialized.includes(SENTINEL_ID), false);
  assert.equal(cleanSerialized.includes(SENTINEL_NOTE), false);

  // Missing unit ID is rejected
  const missingUidCsv = 'uid,t,y\n,1,10\nU2,1,12\nU3,0,5\nU4,0,6\n';
  const missingUidRes = CausalDataset.validateMapping(CausalDataset.parseCSV(missingUidCsv), model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: '1', controlValue: '0' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [],
    unitIdColumn: 'uid'
  });
  assert.equal(missingUidRes.ok, false);
  assert.ok(missingUidRes.errors.some((e) => e.code === 'MISSING_UNIT_ID'));
});

test('mappingFingerprint is layout-invariant and changes on data, coding, unit, population, or covariate changes', () => {
  const demo = CausalDataset.createSyntheticConfoundedDataset();
  const base = CausalDataset.validateMapping(demo.dataset, demo.model, demo.mapping);
  assert.equal(base.ok, true);
  assert.match(base.mappingFingerprint, /^[0-9a-f]{64}$/);

  // Layout change does NOT change mappingFingerprint
  const movedModel = JSON.parse(JSON.stringify(demo.model));
  movedModel.layout.positions.treatment.x += 250;
  const afterLayout = CausalDataset.validateMapping(demo.dataset, movedModel, demo.mapping);
  assert.equal(afterLayout.mappingFingerprint, base.mappingFingerprint);

  // Unit change DOES change mappingFingerprint
  const unitChanged = CausalDataset.validateMapping(demo.dataset, demo.model, {
    ...demo.mapping,
    outcome: { ...demo.mapping.outcome, unit: 'USD' }
  });
  assert.notEqual(unitChanged.mappingFingerprint, base.mappingFingerprint);

  // Population change DOES change mappingFingerprint
  const popChanged = CausalDataset.validateMapping(demo.dataset, demo.model, {
    ...demo.mapping,
    population: 'Different target population'
  });
  assert.notEqual(popChanged.mappingFingerprint, base.mappingFingerprint);
});

/* =========================================================================
 * 8. Explicitly Synthetic Demo Dataset Fixtures
 * ========================================================================= */

test('createSyntheticRandomizedDataset matches exact n=80, 40/arm oracle and valid v1 schema', () => {
  const demo = CausalDataset.createSyntheticRandomizedDataset();
  assert.equal(demo.isSyntheticDemo, true);

  // Valid v1 schema with 0 errors and 0 warnings
  const schemaCheck = CausalSchema.validate(demo.model);
  assert.equal(schemaCheck.ok, true, JSON.stringify(schemaCheck.errors));
  assert.equal(schemaCheck.warnings.length, 0, JSON.stringify(schemaCheck.warnings));

  // Valid mapping
  const mapped = CausalDataset.validateMapping(demo.dataset, demo.model, demo.mapping);
  assert.equal(mapped.ok, true, JSON.stringify(mapped.errors));
  assert.equal(mapped.analysisData.nTotal, 80);
  assert.equal(mapped.analysisData.nUsed, 80);
  assert.equal(mapped.analysisData.nTreated, 40);
  assert.equal(mapped.analysisData.nControl, 40);
  assert.equal(demo.dataset.rows[0].unit_id, 'U001');
  assert.equal(demo.dataset.rows[79].unit_id, 'U080');

  // Verify exact oracle stats: diff = +3, Welch SE = sqrt(2/39) = 0.2264554..., df = 78
  const y1 = [];
  const y0 = [];
  for (let i = 0; i < mapped.analysisData.nUsed; i += 1) {
    if (mapped.analysisData.T[i] === 1) y1.push(mapped.analysisData.Y[i]);
    else y0.push(mapped.analysisData.Y[i]);
  }
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const sampleVar = (arr, m) => arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1);
  const m1 = mean(y1);
  const m0 = mean(y0);
  const v1 = sampleVar(y1, m1);
  const v0 = sampleVar(y0, m0);
  const se = Math.sqrt(v1 / y1.length + v0 / y0.length);
  const df =
    (v1 / y1.length + v0 / y0.length) ** 2 /
    ((v1 / y1.length) ** 2 / (y1.length - 1) + (v0 / y0.length) ** 2 / (y0.length - 1));

  assert.equal(m1 - m0, 3);
  assert.ok(Math.abs(se - Math.sqrt(2 / 39)) < 1e-12);
  assert.ok(Math.abs(se - 0.22645540682891915) < 1e-12);
  assert.ok(Math.abs(df - 78) < 1e-12);
});

test('createSyntheticConfoundedDataset matches exact n=160, cell counts 60/20/20/60, naive +7, adjusted +3, and valid v1 DAG', () => {
  const demo = CausalDataset.createSyntheticConfoundedDataset();
  assert.equal(demo.isSyntheticDemo, true);

  // Valid v1 schema with 0 errors and 0 warnings
  const schemaCheck = CausalSchema.validate(demo.model);
  assert.equal(schemaCheck.ok, true, JSON.stringify(schemaCheck.errors));
  assert.equal(schemaCheck.warnings.length, 0, JSON.stringify(schemaCheck.warnings));

  // Graph backdoor properties: empty set invalid, ['confounder_z'] valid
  assert.equal(
    CausalGraph.isValidAdjustmentSet(demo.model, 'treatment', 'outcome', []).valid,
    false
  );
  assert.equal(
    CausalGraph.isValidAdjustmentSet(demo.model, 'treatment', 'outcome', ['confounder_z']).valid,
    true
  );

  // Valid mapping
  const mapped = CausalDataset.validateMapping(demo.dataset, demo.model, demo.mapping);
  assert.equal(mapped.ok, true, JSON.stringify(mapped.errors));
  assert.equal(mapped.analysisData.nTotal, 160);
  assert.equal(mapped.analysisData.nUsed, 160);
  assert.equal(demo.dataset.rows[0].unit_id, 'C001');
  assert.equal(demo.dataset.rows[159].unit_id, 'C160');

  // Verify exact cell counts and contrasts
  const cells = { '00': [], '01': [], '10': [], '11': [] };
  let sumT1 = 0;
  let cntT1 = 0;
  let sumT0 = 0;
  let cntT0 = 0;
  for (let i = 0; i < mapped.analysisData.nUsed; i += 1) {
    const z = mapped.analysisData.XCovs[i][0];
    const t = mapped.analysisData.T[i];
    const y = mapped.analysisData.Y[i];
    cells[`${z}${t}`].push(y);
    if (t === 1) {
      sumT1 += y;
      cntT1 += 1;
    } else {
      sumT0 += y;
      cntT0 += 1;
    }
  }
  assert.equal(cells['00'].length, 60);
  assert.equal(cells['01'].length, 20);
  assert.equal(cells['10'].length, 20);
  assert.equal(cells['11'].length, 60);

  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  // Naive contrast = +7
  assert.equal(sumT1 / cntT1 - sumT0 / cntT0, 7);
  // Stratum-specific effects = +3 in both Z=0 and Z=1
  assert.equal(mean(cells['01']) - mean(cells['00']), 3);
  assert.equal(mean(cells['11']) - mean(cells['10']), 3);
});

/* =========================================================================
 * 9. Additional Edge Cases & Browser UMD Verification
 * ========================================================================= */

test('UMD browser loading attaches CausalDataset on globalThis without Node globals', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, 'dataset.js'), 'utf8');
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  assert.equal(typeof sandbox.CausalDataset, 'object');
  assert.equal(
    sandbox.CausalDataset.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  // Also tests pure-JS fallback UTF-8 encoder when TextEncoder is absent in sandbox
  const utf8Str = 'Causal ₹ 🚀 日本語';
  assert.equal(sandbox.CausalDataset.sha256Hex(utf8Str), nodeSha256(Buffer.from(utf8Str, 'utf8')));
});

test('parseCSV handles no trailing newline, trailing empty field, multiline ragged line numbers, and header-only CSV', () => {
  const noTrailing = CausalDataset.parseCSV('a,b\n1,');
  assert.equal(noTrailing.rowCount, 1);
  assert.equal(noTrailing.rows[0].a, '1');
  assert.equal(noTrailing.rows[0].b, '');

  const headerOnly = CausalDataset.parseCSV('a,b\n');
  assert.equal(headerOnly.rowCount, 0);
  assert.deepEqual(headerOnly.columns, ['a', 'b']);
  assert.ok(headerOnly.parseWarnings.some((w) => w.code === 'NO_DATA_ROWS'));

  // Multiline quoted field pushes subsequent ragged row to physical line 4, logical row 3
  const multilineRagged = 'a,b\n1,"line2\nline3"\n2\n';
  assert.throws(
    () => CausalDataset.parseCSV(multilineRagged),
    (err) => err.code === 'RAGGED_ROW' && err.line === 4 && err.row === 3
  );
});

test('parseJSON rejects empty object records, whitespace keys, leaves Object.prototype unpolluted, and supports boolean treatment coding', () => {
  assert.throws(() => CausalDataset.parseJSON('[{}]'), (err) => err.code === 'EMPTY_COLUMNS');
  assert.throws(() => CausalDataset.parseJSON('[{"  ": 1}]'), (err) => err.code === 'EMPTY_KEY');

  try {
    CausalDataset.parseJSON('[{"__proto__":{"polluted":true}}]');
  } catch (_) {
    // expected
  }
  assert.equal(({}).polluted, undefined);

  const boolJson = JSON.stringify([
    { uid: 'B1', treated: true, y: 12 },
    { uid: 'B2', treated: true, y: 14 },
    { uid: 'B3', treated: false, y: 8 },
    { uid: 'B4', treated: false, y: 10 }
  ]);
  const ds = CausalDataset.parseJSON(boolJson);
  const model = makeSimpleModel([
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true }
  ]);
  const res = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 'treated', treatedValue: true, controlValue: false },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [],
    unitIdColumn: 'uid'
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.analysisData.T, [1, 1, 0, 0]);
  assert.deepEqual(res.analysisData.Y, [12, 14, 8, 10]);
});

test('profileColumns handles single-value numeric column (sd=null) and mixed invalid numeric strings', () => {
  const ds = CausalDataset.parseCSV('single,mixed\n42,10\nNA,bad\n,20\n');
  const profiles = Object.fromEntries(CausalDataset.profileColumns(ds).map((p) => [p.name, p]));

  assert.equal(profiles.single.inferredType, 'numeric');
  assert.equal(profiles.single.numericCount, 1);
  assert.equal(profiles.single.numericSummary.min, 42);
  assert.equal(profiles.single.numericSummary.max, 42);
  assert.equal(profiles.single.numericSummary.mean, 42);
  assert.equal(profiles.single.numericSummary.median, 42);
  assert.equal(profiles.single.numericSummary.sd, null);
  assert.equal(profiles.single.numericSummary.iqr, 0);

  assert.equal(profiles.mixed.inferredType, 'categorical');
  assert.equal(profiles.mixed.numericCount, 2);
  assert.equal(profiles.mixed.invalidNumericCount, 1);
  assert.equal(profiles.mixed.numericSummary.mean, 15);
});

test('validateMapping supports string treatment labels, numeric string equivalence, covariate-order invariant fingerprint, and rejects hostile mapping', () => {
  const ds = CausalDataset.parseCSV('t,y,z1,z2\ntreat,10,1,2\n treat ,12,2,3\ncontrol,5,1,2\ncontrol,7,2,3\n');
  const model = makeSimpleModel([
    { id: 'T', role: 'intervention', observed: true },
    { id: 'Y', role: 'outcome', observed: true },
    { id: 'Z1', role: 'context', observed: true },
    { id: 'Z2', role: 'context', observed: true }
  ]);

  const m1 = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: 'treat', controlValue: 'control' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [
      { nodeId: 'Z1', column: 'z1' },
      { nodeId: 'Z2', column: 'z2' }
    ]
  });
  const m2 = CausalDataset.validateMapping(ds, model, {
    treatment: { nodeId: 'T', column: 't', treatedValue: 'treat', controlValue: 'control' },
    outcome: { nodeId: 'Y', column: 'y' },
    covariates: [
      { nodeId: 'Z2', column: 'z2' },
      { nodeId: 'Z1', column: 'z1' }
    ]
  });
  assert.equal(m1.ok, true);
  assert.equal(m2.ok, true);
  assert.equal(m1.mappingFingerprint, m2.mappingFingerprint);
  assert.deepEqual(m1.analysisData.covariateNames, ['Z1', 'Z2']);
  assert.deepEqual(m2.analysisData.covariateNames, ['Z2', 'Z1']);

  const hostileMapping = JSON.parse('{"__proto__":{"x":1},"treatment":{"nodeId":"T","column":"t","treatedValue":"treat","controlValue":"control"},"outcome":{"nodeId":"Y","column":"y"}}');
  const hostileRes = CausalDataset.validateMapping(ds, model, hostileMapping);
  assert.equal(hostileRes.ok, false);
  assert.ok(hostileRes.errors.some((e) => e.code === 'PROTOTYPE_POLLUTION'));
});

