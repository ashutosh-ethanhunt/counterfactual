/* Pure, deterministic local dataset ingestion, FIPS 180-4 SHA-256 hashing,
 * canonical fingerprinting, column profiling, mapping validation, and synthetic
 * demo fixtures for Counterfactual.
 * Zero-dependency UMD module (browser global: CausalDataset, Node: module.exports).
 *
 * Privacy & memory discipline:
 *   - All parsed rows remain strictly in memory (inMemoryOnly: true).
 *   - Never writes to localStorage, sessionStorage, indexedDB, console, or network.
 *   - Summaries, errors, warnings, and fingerprints never echo raw row cells or
 *     raw unit identifiers.
 */
(function (root) {
  'use strict';

  const LIMITS = Object.freeze({
    MAX_BYTES: 5 * 1024 * 1024,
    MAX_ROWS: 50000,
    MAX_COLS: 100
  });

  const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
  const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_KEYS);

  const SUPPORTED_DESIGN_STRUCTURES = Object.freeze(['independent_units']);
  const UNSUPPORTED_DESIGN_STRUCTURES = new Set(['clustered', 'repeated', 'longitudinal']);

  const MISSING_STRING_TOKENS = new Set([
    '',
    'na',
    'n/a',
    'null',
    'nan',
    'none',
    'undefined'
  ]);

  const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  const MAX_UNIQUE_SAMPLE = 10;

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function cmpStr(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function makeError(code, message, details) {
    const err = new Error(message);
    err.code = code;
    if (details && typeof details === 'object') {
      const keys = Object.keys(details);
      for (let i = 0; i < keys.length; i += 1) {
        err[keys[i]] = details[keys[i]];
      }
    }
    return err;
  }

  function normalizeZero(n) {
    return n === 0 ? 0 : n;
  }

  /* =========================================================================
   * 1. Pure-JS UTF-8 Encoding & FIPS 180-4 SHA-256
   * ========================================================================= */

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const bytes = [];
    for (let i = 0; i < str.length; i += 1) {
      let cp = str.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
          i += 1;
        }
      }
      if (cp <= 0x7f) {
        bytes.push(cp);
      } else if (cp <= 0x7ff) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp <= 0xffff) {
        bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      }
    }
    return new Uint8Array(bytes);
  }

  function sha256Hex(input) {
    let bytes;
    if (typeof input === 'string') {
      bytes = utf8Encode(input);
    } else if (input instanceof Uint8Array) {
      bytes = input;
    } else {
      throw new TypeError('sha256Hex expects a string or Uint8Array.');
    }

    const len = bytes.length;
    const bitLen = len * 8;
    const paddedLen = (((len + 9) + 63) >> 6) << 6;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes, 0);
    padded[len] = 0x80;

    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    padded[paddedLen - 8] = (hi >>> 24) & 0xff;
    padded[paddedLen - 7] = (hi >>> 16) & 0xff;
    padded[paddedLen - 6] = (hi >>> 8) & 0xff;
    padded[paddedLen - 5] = hi & 0xff;
    padded[paddedLen - 4] = (lo >>> 24) & 0xff;
    padded[paddedLen - 3] = (lo >>> 16) & 0xff;
    padded[paddedLen - 2] = (lo >>> 8) & 0xff;
    padded[paddedLen - 1] = lo & 0xff;

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        const j = offset + i * 4;
        w[i] =
          ((padded[j] << 24) |
            (padded[j + 1] << 16) |
            (padded[j + 2] << 8) |
            padded[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i += 1) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i += 1) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    const words = [h0, h1, h2, h3, h4, h5, h6, h7];
    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += words[i].toString(16).padStart(8, '0');
    }
    return hex;
  }

  /* =========================================================================
   * 2. Deterministic Canonical Serialization & Fingerprinting
   * ========================================================================= */

  function serializeInner(value, seen, path) {
    if (value === null) return 'null';

    const t = typeof value;
    if (t === 'boolean') return value ? 'true' : 'false';
    if (t === 'string') return JSON.stringify(value);
    if (t === 'number') {
      if (!Number.isFinite(value)) {
        throw makeError(
          'NON_FINITE_NUMBER',
          'canonicalSerialize does not accept non-finite number at "' + (path || '$') + '".'
        );
      }
      return JSON.stringify(normalizeZero(value));
    }
    if (t !== 'object') {
      throw makeError(
        'UNSUPPORTED_TYPE',
        'canonicalSerialize does not accept type "' + t + '" at "' + (path || '$') + '".'
      );
    }

    if (seen.has(value)) {
      throw makeError(
        'CIRCULAR_REFERENCE',
        'canonicalSerialize encountered a circular reference at "' + (path || '$') + '".'
      );
    }

    if (Array.isArray(value)) {
      seen.add(value);
      const parts = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        parts[i] = serializeInner(value[i], seen, path + '[' + i + ']');
      }
      seen.delete(value);
      return '[' + parts.join(',') + ']';
    }

    if (!isPlainObject(value)) {
      throw makeError(
        'UNSUPPORTED_OBJECT',
        'canonicalSerialize only accepts plain objects and arrays at "' + (path || '$') + '".'
      );
    }

    const ownNames = Object.getOwnPropertyNames(value);
    for (let i = 0; i < ownNames.length; i += 1) {
      if (FORBIDDEN_KEY_SET.has(ownNames[i])) {
        throw makeError(
          'PROTOTYPE_POLLUTION',
          'Forbidden prototype key "' + ownNames[i] + '" encountered at "' + (path || '$') + '".'
        );
      }
    }

    const keys = Object.keys(value).sort(cmpStr);
    seen.add(value);
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = value[k];
      if (v === undefined) continue;
      const childPath = path ? path + '.' + k : k;
      parts.push(JSON.stringify(k) + ':' + serializeInner(v, seen, childPath));
    }
    seen.delete(value);
    return '{' + parts.join(',') + '}';
  }

  function canonicalSerialize(value) {
    return serializeInner(value, new WeakSet(), '');
  }

  function canonicalFingerprint(payload, version) {
    const v = version === undefined ? 1 : version;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw makeError('INVALID_FINGERPRINT_VERSION', 'Fingerprint version must be a positive integer.');
    }
    return sha256Hex(canonicalSerialize({ fingerprintVersion: v, payload }));
  }

  /* =========================================================================
   * 3. Strict Numeric & Missingness Parsing
   * ========================================================================= */

  function isMissingRaw(raw) {
    if (raw === null || raw === undefined) return true;
    if (typeof raw === 'number') return Number.isNaN(raw);
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      return trimmed === '' || MISSING_STRING_TOKENS.has(trimmed.toLowerCase());
    }
    return false;
  }

  function parseStrictNumber(raw) {
    if (raw === null || raw === undefined) {
      return { valid: false, missing: true, value: null };
    }
    if (typeof raw === 'number') {
      if (Number.isFinite(raw)) {
        return { valid: true, missing: false, value: normalizeZero(raw) };
      }
      return { valid: false, missing: Number.isNaN(raw), value: null };
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed === '' || MISSING_STRING_TOKENS.has(trimmed.toLowerCase())) {
        return { valid: false, missing: true, value: null };
      }
      if (!STRICT_NUMBER_RE.test(trimmed)) {
        return { valid: false, missing: false, value: null };
      }
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        return { valid: false, missing: false, value: null };
      }
      return { valid: true, missing: false, value: normalizeZero(num) };
    }
    return { valid: false, missing: false, value: null };
  }

  /* =========================================================================
   * 4. Bounded Local Ingestion: parseCSV & parseJSON
   * ========================================================================= */

  function resolveCaps(opts) {
    const options = isPlainObject(opts) ? opts : {};
    const maxBytes = options.maxBytes !== undefined ? options.maxBytes : LIMITS.MAX_BYTES;
    const maxRows = options.maxRows !== undefined ? options.maxRows : LIMITS.MAX_ROWS;
    const maxCols = options.maxCols !== undefined ? options.maxCols : LIMITS.MAX_COLS;

    if (typeof maxBytes !== 'number' || !Number.isInteger(maxBytes) || maxBytes < 1) {
      throw makeError('INVALID_OPTION', 'opts.maxBytes must be a positive integer.');
    }
    if (typeof maxRows !== 'number' || !Number.isInteger(maxRows) || maxRows < 1) {
      throw makeError('INVALID_OPTION', 'opts.maxRows must be a positive integer.');
    }
    if (typeof maxCols !== 'number' || !Number.isInteger(maxCols) || maxCols < 1) {
      throw makeError('INVALID_OPTION', 'opts.maxCols must be a positive integer.');
    }
    return { maxBytes, maxRows, maxCols };
  }

  function parseCSV(text, opts) {
    if (typeof text !== 'string') {
      throw makeError('INVALID_INPUT', 'parseCSV expects a string input.');
    }

    const caps = resolveCaps(opts);
    const rawBytes = utf8Encode(text);
    const byteLength = rawBytes.length;

    if (byteLength > caps.maxBytes) {
      throw makeError(
        'PAYLOAD_TOO_LARGE',
        'CSV input (' + byteLength + ' bytes) exceeds maximum allowed size of ' + caps.maxBytes + ' bytes.',
        { byteLength, maxBytes: caps.maxBytes }
      );
    }

    // Hash EXACT raw input bytes BEFORE stripping BOM.
    const rawSha256 = sha256Hex(rawBytes);
    const parseWarnings = [];

    let body = text;
    if (body.length > 0 && body.charCodeAt(0) === 0xfeff) {
      body = body.slice(1);
      parseWarnings.push({
        code: 'UTF8_BOM_STRIPPED',
        message: 'Stripped leading UTF-8 BOM for parsing; rawSha256 hashes exact original bytes.'
      });
    }

    if (body.length === 0) {
      throw makeError('EMPTY_CSV', 'CSV input is empty.');
    }

    let columns = null;
    const rows = [];

    let fields = [];
    let field = '';
    let inQuotes = false;
    let afterQuote = false;
    let atFieldStart = true;
    let line = 1;
    let recordStartLine = 1;
    let quoteStartLine = 1;
    let logicalRow = 1;

    function finishRecord(endLine) {
      if (columns === null) {
        // Validate header row (logicalRow === 1)
        if (fields.length > caps.maxCols) {
          throw makeError(
            'TOO_MANY_COLUMNS',
            'CSV header has ' + fields.length + ' columns, exceeding maximum of ' + caps.maxCols + '.',
            { columnCount: fields.length, maxCols: caps.maxCols, line: recordStartLine, row: logicalRow }
          );
        }
        const seenHeaders = new Set();
        const validated = new Array(fields.length);
        for (let c = 0; c < fields.length; c += 1) {
          const name = fields[c];
          const trimmed = name.trim();
          if (trimmed === '') {
            throw makeError(
              'EMPTY_HEADER',
              'Empty or whitespace-only column header at column ' + (c + 1) + ' (line ' + recordStartLine + ').',
              { columnIndex: c + 1, line: recordStartLine, row: logicalRow }
            );
          }
          if (FORBIDDEN_KEY_SET.has(name) || FORBIDDEN_KEY_SET.has(trimmed)) {
            throw makeError(
              'UNSAFE_HEADER',
              'Unsafe column header "' + name + '" at column ' + (c + 1) + ' (line ' + recordStartLine + ').',
              { columnIndex: c + 1, line: recordStartLine, row: logicalRow }
            );
          }
          if (seenHeaders.has(name)) {
            throw makeError(
              'DUPLICATE_HEADER',
              'Duplicate column header "' + name + '" at column ' + (c + 1) + ' (line ' + recordStartLine + ').',
              { columnIndex: c + 1, line: recordStartLine, row: logicalRow }
            );
          }
          seenHeaders.add(name);
          validated[c] = name;
        }
        columns = validated;
      } else {
        if (rows.length >= caps.maxRows) {
          throw makeError(
            'TOO_MANY_ROWS',
            'CSV data exceeds maximum allowed row count of ' + caps.maxRows + ' (at line ' + recordStartLine + ', row ' + logicalRow + ').',
            { maxRows: caps.maxRows, line: recordStartLine, row: logicalRow }
          );
        }
        if (fields.length !== columns.length) {
          throw makeError(
            'RAGGED_ROW',
            'Ragged CSV row at line ' + recordStartLine + ' (row ' + logicalRow + '): expected ' +
              columns.length + ' column(s), found ' + fields.length + '.',
            { expected: columns.length, actual: fields.length, line: recordStartLine, row: logicalRow }
          );
        }
        const rowObj = Object.create(null);
        for (let c = 0; c < columns.length; c += 1) {
          rowObj[columns[c]] = fields[c];
        }
        rows.push(rowObj);
      }

      fields = [];
      field = '';
      inQuotes = false;
      afterQuote = false;
      atFieldStart = true;
      logicalRow += 1;
      recordStartLine = endLine;
    }

    const len = body.length;
    for (let i = 0; i < len; i += 1) {
      const ch = body[i];

      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < len && body[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
            afterQuote = true;
          }
        } else if (ch === '\r') {
          if (i + 1 < len && body[i + 1] === '\n') {
            field += '\r\n';
            i += 1;
          } else {
            field += '\r';
          }
          line += 1;
        } else if (ch === '\n') {
          field += '\n';
          line += 1;
        } else {
          field += ch;
        }
        continue;
      }

      if (afterQuote) {
        if (ch === ',') {
          fields.push(field);
          field = '';
          afterQuote = false;
          atFieldStart = true;
        } else if (ch === '\r' || ch === '\n') {
          if (ch === '\r' && i + 1 < len && body[i + 1] === '\n') {
            i += 1;
          }
          line += 1;
          fields.push(field);
          finishRecord(line);
        } else {
          throw makeError(
            'UNEXPECTED_CHAR_AFTER_QUOTE',
            'Unexpected character after closing quote at line ' + line + ' (row ' + logicalRow + ').',
            { line, row: logicalRow }
          );
        }
        continue;
      }

      if (ch === '"') {
        if (atFieldStart) {
          inQuotes = true;
          atFieldStart = false;
          quoteStartLine = line;
        } else {
          throw makeError(
            'UNEXPECTED_QUOTE_IN_UNQUOTED_FIELD',
            'Unexpected quote inside unquoted field at line ' + line + ' (row ' + logicalRow + ').',
            { line, row: logicalRow }
          );
        }
      } else if (ch === ',') {
        fields.push(field);
        field = '';
        atFieldStart = true;
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && i + 1 < len && body[i + 1] === '\n') {
          i += 1;
        }
        line += 1;
        fields.push(field);
        finishRecord(line);
      } else {
        field += ch;
        atFieldStart = false;
      }
    }

    if (inQuotes) {
      throw makeError(
        'UNCLOSED_QUOTE',
        'Unclosed quoted field starting at line ' + quoteStartLine + ' (row ' + logicalRow + ').',
        { line: quoteStartLine, row: logicalRow }
      );
    }

    // Flush final record unless we ended cleanly right after a trailing newline.
    const atCleanTrailingNewline =
      columns !== null && fields.length === 0 && atFieldStart && !afterQuote && field === '';
    if (!atCleanTrailingNewline) {
      fields.push(field);
      finishRecord(line);
    }

    if (columns === null || columns.length === 0) {
      throw makeError('EMPTY_CSV', 'CSV input contains no valid header row.');
    }

    if (rows.length === 0) {
      parseWarnings.push({
        code: 'NO_DATA_ROWS',
        message: 'CSV contains headers but no data rows.'
      });
    }

    return {
      format: 'csv',
      rawSha256,
      byteLength,
      columns,
      rows,
      rowCount: rows.length,
      parseWarnings,
      inMemoryOnly: true
    };
  }

  function parseJSON(text, opts) {
    if (typeof text !== 'string') {
      throw makeError('INVALID_INPUT', 'parseJSON expects a string input.');
    }

    const caps = resolveCaps(opts);
    const rawBytes = utf8Encode(text);
    const byteLength = rawBytes.length;

    if (byteLength > caps.maxBytes) {
      throw makeError(
        'PAYLOAD_TOO_LARGE',
        'JSON input (' + byteLength + ' bytes) exceeds maximum allowed size of ' + caps.maxBytes + ' bytes.',
        { byteLength, maxBytes: caps.maxBytes }
      );
    }

    const rawSha256 = sha256Hex(rawBytes);

    let parsed;
    try {
      parsed = JSON.parse(text, function (key, value) {
        if (key !== '' && (FORBIDDEN_KEY_SET.has(key) || FORBIDDEN_KEY_SET.has(key.trim()))) {
          throw makeError(
            'UNSAFE_KEY',
            'Forbidden prototype property "' + key + '" is not allowed in JSON dataset.'
          );
        }
        return value;
      });
    } catch (err) {
      if (err && err.code === 'UNSAFE_KEY') throw err;
      throw makeError('INVALID_JSON', 'Malformed JSON input: ' + (err && err.message ? err.message : String(err)));
    }

    if (!Array.isArray(parsed)) {
      throw makeError('INVALID_JSON_ROOT', 'JSON dataset must be a top-level array of flat plain objects.');
    }
    if (parsed.length === 0) {
      throw makeError('EMPTY_JSON_ARRAY', 'JSON dataset array is empty.');
    }
    if (parsed.length > caps.maxRows) {
      throw makeError(
        'TOO_MANY_ROWS',
        'JSON dataset has ' + parsed.length + ' rows, exceeding maximum of ' + caps.maxRows + '.',
        { rowCount: parsed.length, maxRows: caps.maxRows }
      );
    }

    const columns = [];
    const columnSet = new Set();

    for (let i = 0; i < parsed.length; i += 1) {
      const record = parsed[i];
      const rowNum = i + 1;
      if (!isPlainObject(record)) {
        throw makeError(
          'INVALID_JSON_ROW',
          'Row ' + rowNum + ' must be a flat plain object.',
          { row: rowNum }
        );
      }

      const ownKeys = Object.getOwnPropertyNames(record);
      for (let j = 0; j < ownKeys.length; j += 1) {
        const key = ownKeys[j];
        const trimmed = key.trim();
        if (FORBIDDEN_KEY_SET.has(key) || FORBIDDEN_KEY_SET.has(trimmed)) {
          throw makeError(
            'UNSAFE_KEY',
            'Unsafe key "' + key + '" at row ' + rowNum + '.',
            { row: rowNum }
          );
        }
        if (trimmed === '') {
          throw makeError(
            'EMPTY_KEY',
            'Empty or whitespace-only key at row ' + rowNum + '.',
            { row: rowNum }
          );
        }

        const val = record[key];
        if (val !== null && typeof val === 'object') {
          throw makeError(
            'NESTED_VALUE_NOT_ALLOWED',
            'Nested objects or arrays are not allowed (row ' + rowNum + ', key "' + key + '").',
            { row: rowNum, column: key }
          );
        }
        if (typeof val === 'number' && !Number.isFinite(val)) {
          throw makeError(
            'NON_FINITE_NUMBER',
            'Non-finite numeric value at row ' + rowNum + ', key "' + key + '".',
            { row: rowNum, column: key }
          );
        }
        if (val !== null && typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
          throw makeError(
            'INVALID_CELL_VALUE',
            'Unsupported value type at row ' + rowNum + ', key "' + key + '".',
            { row: rowNum, column: key }
          );
        }

        if (!columnSet.has(key)) {
          columnSet.add(key);
          columns.push(key);
          if (columns.length > caps.maxCols) {
            throw makeError(
              'TOO_MANY_COLUMNS',
              'JSON dataset exceeds maximum allowed column count of ' + caps.maxCols + '.',
              { maxCols: caps.maxCols, row: rowNum }
            );
          }
        }
      }
    }

    if (columns.length === 0) {
      throw makeError('EMPTY_COLUMNS', 'JSON dataset records contain no columns.');
    }

    const rows = new Array(parsed.length);
    let rowsWithAbsentKeys = 0;

    for (let i = 0; i < parsed.length; i += 1) {
      const src = parsed[i];
      const rowObj = Object.create(null);
      let hadAbsent = false;
      for (let c = 0; c < columns.length; c += 1) {
        const col = columns[c];
        if (hasOwn(src, col)) {
          const val = src[col];
          rowObj[col] = typeof val === 'number' ? normalizeZero(val) : val;
        } else {
          rowObj[col] = null;
          hadAbsent = true;
        }
      }
      if (hadAbsent) rowsWithAbsentKeys += 1;
      rows[i] = rowObj;
    }

    const parseWarnings = [];
    if (rowsWithAbsentKeys > 0) {
      parseWarnings.push({
        code: 'INCONSISTENT_ROW_KEYS',
        message: rowsWithAbsentKeys + ' row(s) omitted keys present in other rows; absent cells were filled with null (no zero coercion).'
      });
    }

    return {
      format: 'json',
      rawSha256,
      byteLength,
      columns,
      rows,
      rowCount: rows.length,
      parseWarnings,
      inMemoryOnly: true
    };
  }

  /* =========================================================================
   * 5. Column Profiling
   * ========================================================================= */

  function linearQuantile(sorted, p) {
    const n = sorted.length;
    if (n === 0) return null;
    if (n === 1) return normalizeZero(sorted[0]);
    const idx = p * (n - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return normalizeZero(sorted[lo]);
    return normalizeZero(sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]));
  }

  function computeNumericSummary(values) {
    const n = values.length;
    if (n === 0) return null;

    const sorted = values.slice().sort((a, b) => a - b);
    let mean = 0;
    let m2 = 0;
    for (let i = 0; i < n; i += 1) {
      const x = sorted[i];
      const delta = x - mean;
      mean += delta / (i + 1);
      m2 += delta * (x - mean);
    }

    const q1 = linearQuantile(sorted, 0.25);
    const median = linearQuantile(sorted, 0.5);
    const q3 = linearQuantile(sorted, 0.75);
    const sd = n >= 2 ? normalizeZero(Math.sqrt(m2 / (n - 1))) : null;

    return {
      min: normalizeZero(sorted[0]),
      max: normalizeZero(sorted[n - 1]),
      mean: normalizeZero(mean),
      median,
      sd,
      iqr: normalizeZero(q3 - q1)
    };
  }

  function canonicalNonMissingToken(raw) {
    if (typeof raw === 'number') return String(normalizeZero(raw));
    if (typeof raw === 'boolean') return raw ? 'true' : 'false';
    return String(raw).trim();
  }

  function profileColumns(dataset) {
    if (!dataset || !Array.isArray(dataset.columns) || !Array.isArray(dataset.rows)) {
      throw makeError('INVALID_DATASET', 'profileColumns expects a parsed dataset with columns and rows.');
    }

    const rowCount = dataset.rows.length;
    const profiles = new Array(dataset.columns.length);

    for (let c = 0; c < dataset.columns.length; c += 1) {
      const name = dataset.columns[c];
      let missingCount = 0;
      let numericCount = 0;
      let invalidNumericCount = 0;
      const uniqueSet = new Set();
      const uniqueValuesSample = [];
      const numericValues = [];

      for (let r = 0; r < rowCount; r += 1) {
        const row = dataset.rows[r];
        const raw = row && hasOwn(row, name) ? row[name] : null;
        if (isMissingRaw(raw)) {
          missingCount += 1;
          continue;
        }

        const token = canonicalNonMissingToken(raw);
        if (!uniqueSet.has(token)) {
          uniqueSet.add(token);
          if (uniqueValuesSample.length < MAX_UNIQUE_SAMPLE) {
            uniqueValuesSample.push(token);
          }
        }

        const parsedNum = parseStrictNumber(raw);
        if (parsedNum.valid) {
          numericCount += 1;
          numericValues.push(parsedNum.value);
        } else {
          invalidNumericCount += 1;
        }
      }

      const nonMissingCount = rowCount - missingCount;
      const missingRate = rowCount > 0 ? normalizeZero(missingCount / rowCount) : 0;
      const uniqueCount = uniqueSet.size;
      const isBinary = uniqueCount === 2;

      let inferredType;
      if (nonMissingCount === 0) {
        inferredType = 'empty';
      } else if (isBinary) {
        inferredType = 'binary';
      } else if (invalidNumericCount === 0 && numericCount > 0) {
        inferredType = 'numeric';
      } else {
        inferredType = 'categorical';
      }

      profiles[c] = {
        name,
        rowCount,
        missingCount,
        missingRate,
        nonMissingCount,
        uniqueCount,
        numericCount,
        invalidNumericCount,
        inferredType,
        isBinary,
        uniqueValuesSample,
        numericSummary: numericCount > 0 ? computeNumericSummary(numericValues) : null
      };
    }

    return profiles;
  }

  /* =========================================================================
   * 6. Strict Mapping Validation & Row Extraction
   * ========================================================================= */

  function scanForbiddenKeysDeep(value, path, seen, errors) {
    if (typeof value !== 'object' || value === null) return;
    if (seen.has(value)) {
      errors.push({
        code: 'CIRCULAR_REFERENCE',
        path,
        message: 'Mapping contains a circular JavaScript reference.'
      });
      return;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        scanForbiddenKeysDeep(value[i], path + '[' + i + ']', seen, errors);
      }
      seen.delete(value);
      return;
    }
    const keys = Object.getOwnPropertyNames(value);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const nextPath = path ? path + '.' + k : k;
      if (FORBIDDEN_KEY_SET.has(k)) {
        errors.push({
          code: 'PROTOTYPE_POLLUTION',
          path: nextPath,
          message: 'Forbidden property name "' + k + '" is not allowed in mapping.'
        });
        continue;
      }
      scanForbiddenKeysDeep(value[k], nextPath, seen, errors);
    }
    seen.delete(value);
  }

  function parseTreatmentCodeDef(rawCode, label, path, errors) {
    if (rawCode === undefined || rawCode === null) {
      errors.push({
        code: 'MISSING_TREATMENT_CODING',
        path,
        message: 'Explicit ' + label + ' must be provided for binary treatment coding.'
      });
      return null;
    }
    const t = typeof rawCode;
    if (t === 'number') {
      if (!Number.isFinite(rawCode)) {
        errors.push({
          code: 'INVALID_TREATMENT_CODING',
          path,
          message: label + ' must be a finite primitive value.'
        });
        return null;
      }
      const norm = normalizeZero(rawCode);
      return { text: String(norm), numeric: norm };
    }
    if (t === 'boolean') {
      return { text: rawCode ? 'true' : 'false', numeric: null };
    }
    if (t === 'string') {
      const trimmed = rawCode.trim();
      if (trimmed === '') {
        errors.push({
          code: 'MISSING_TREATMENT_CODING',
          path,
          message: 'Explicit ' + label + ' cannot be empty or whitespace.'
        });
        return null;
      }
      const numCheck = parseStrictNumber(trimmed);
      return { text: trimmed, numeric: numCheck.valid ? numCheck.value : null };
    }
    errors.push({
      code: 'INVALID_TREATMENT_CODING',
      path,
      message: label + ' must be a string, finite number, or boolean.'
    });
    return null;
  }

  function matchesCodeDef(rawCell, codeDef) {
    const token = canonicalNonMissingToken(rawCell);
    if (token === codeDef.text) return true;
    if (codeDef.numeric !== null) {
      const numCheck = parseStrictNumber(rawCell);
      if (numCheck.valid && numCheck.value === codeDef.numeric) return true;
    }
    return false;
  }

  function codesAreIndistinct(a, b) {
    if (a.text === b.text) return true;
    if (a.numeric !== null && b.numeric !== null && a.numeric === b.numeric) return true;
    return false;
  }

  function validateOptionalStringField(val, path, errors) {
    if (val === undefined || val === null) return '';
    if (typeof val !== 'string') {
      errors.push({
        code: 'INVALID_METADATA_FIELD',
        path,
        message: path + ' must be a string when provided.'
      });
      return '';
    }
    return val.trim();
  }

  function validateMapping(dataset, model, mapping) {
    const errors = [];
    const warnings = [];

    if (
      !dataset ||
      typeof dataset !== 'object' ||
      !Array.isArray(dataset.columns) ||
      !Array.isArray(dataset.rows) ||
      typeof dataset.rawSha256 !== 'string' ||
      dataset.rawSha256.length === 0
    ) {
      errors.push({
        code: 'INVALID_DATASET',
        path: 'dataset',
        message: 'A parsed in-memory dataset with columns, rows, and rawSha256 is required.'
      });
    }

    if (!model || typeof model !== 'object' || !Array.isArray(model.nodes)) {
      errors.push({
        code: 'INVALID_MODEL',
        path: 'model',
        message: 'A causal model with a nodes array is required.'
      });
    }

    if (!isPlainObject(mapping)) {
      errors.push({
        code: 'INVALID_MAPPING',
        path: 'mapping',
        message: 'Mapping specification must be a plain object.'
      });
    } else {
      scanForbiddenKeysDeep(mapping, 'mapping', new WeakSet(), errors);
    }

    if (errors.length > 0) {
      return { ok: false, errors, warnings, analysisData: null, summary: null, mappingFingerprint: null };
    }

    // Design structure validation
    const designStructure =
      mapping.designStructure === undefined || mapping.designStructure === null
        ? 'independent_units'
        : mapping.designStructure;

    if (
      typeof designStructure !== 'string' ||
      UNSUPPORTED_DESIGN_STRUCTURES.has(designStructure) ||
      SUPPORTED_DESIGN_STRUCTURES.indexOf(designStructure) === -1
    ) {
      errors.push({
        code: 'UNSUPPORTED_DESIGN_STRUCTURE',
        path: 'designStructure',
        message: 'Unsupported repeated, clustered, or longitudinal design; v1 requires one independent row per unit.'
      });
    }

    // Build lookups
    const nodeMap = new Map();
    for (let i = 0; i < model.nodes.length; i += 1) {
      const n = model.nodes[i];
      if (n && typeof n === 'object' && typeof n.id === 'string' && n.id.length > 0) {
        nodeMap.set(n.id, n);
      }
    }
    const columnSet = new Set(dataset.columns);

    const usedNodes = new Set();
    const usedColumns = new Set();

    function checkNodeAndColumn(entry, path, label) {
      if (!isPlainObject(entry)) {
        errors.push({
          code: 'INVALID_MAPPING_ENTRY',
          path,
          message: label + ' mapping must be a plain object with nodeId and column.'
        });
        return null;
      }

      const nodeId = entry.nodeId;
      const column = entry.column;
      const unit = validateOptionalStringField(entry.unit, path + '.unit', errors);

      if (typeof nodeId !== 'string' || nodeId.trim() === '') {
        errors.push({
          code: 'MISSING_NODE_ID',
          path: path + '.nodeId',
          message: label + ' nodeId must be a non-empty string.'
        });
      } else if (!nodeMap.has(nodeId)) {
        errors.push({
          code: 'UNKNOWN_NODE',
          path: path + '.nodeId',
          message: label + ' references unknown graph node "' + nodeId + '".'
        });
      } else {
        const node = nodeMap.get(nodeId);
        if (node.observed === false) {
          errors.push({
            code: 'UNOBSERVED_NODE',
            path: path + '.nodeId',
            message: label + ' node "' + nodeId + '" is marked latent/unobserved (observed: false) and cannot be mapped to a dataset column.'
          });
        }
        if (usedNodes.has(nodeId)) {
          errors.push({
            code: 'DUPLICATE_MAPPED_NODE',
            path: path + '.nodeId',
            message: 'Graph node "' + nodeId + '" is mapped more than once; all mapped nodes must be distinct.'
          });
        } else {
          usedNodes.add(nodeId);
        }
      }

      if (typeof column !== 'string' || column.trim() === '') {
        errors.push({
          code: 'MISSING_COLUMN',
          path: path + '.column',
          message: label + ' column must be a non-empty string.'
        });
      } else if (!columnSet.has(column)) {
        errors.push({
          code: 'UNKNOWN_COLUMN',
          path: path + '.column',
          message: label + ' references unknown dataset column "' + column + '".'
        });
      } else if (usedColumns.has(column)) {
        errors.push({
          code: 'DUPLICATE_MAPPED_COLUMN',
          path: path + '.column',
          message: 'Dataset column "' + column + '" is mapped more than once; all mapped columns must be distinct.'
        });
      } else {
        usedColumns.add(column);
      }

      return { nodeId, column, unit };
    }

    const treatmentSpec = checkNodeAndColumn(mapping.treatment, 'treatment', 'Treatment');
    const outcomeSpec = checkNodeAndColumn(mapping.outcome, 'outcome', 'Outcome');

    let treatedDef = null;
    let controlDef = null;
    if (isPlainObject(mapping.treatment)) {
      treatedDef = parseTreatmentCodeDef(
        mapping.treatment.treatedValue,
        'treatedValue',
        'treatment.treatedValue',
        errors
      );
      controlDef = parseTreatmentCodeDef(
        mapping.treatment.controlValue,
        'controlValue',
        'treatment.controlValue',
        errors
      );
      if (treatedDef && controlDef && codesAreIndistinct(treatedDef, controlDef)) {
        errors.push({
          code: 'INDISTINCT_TREATMENT_CODING',
          path: 'treatment',
          message: 'treatedValue and controlValue must be distinct for binary treatment coding.'
        });
      }
    }

    const covariateSpecs = [];
    if (mapping.covariates !== undefined && mapping.covariates !== null) {
      if (!Array.isArray(mapping.covariates)) {
        errors.push({
          code: 'INVALID_COVARIATES',
          path: 'covariates',
          message: 'covariates must be an array of { nodeId, column, unit? } objects.'
        });
      } else {
        for (let i = 0; i < mapping.covariates.length; i += 1) {
          const spec = checkNodeAndColumn(
            mapping.covariates[i],
            'covariates[' + i + ']',
            'Covariate[' + i + ']'
          );
          if (spec) covariateSpecs.push(spec);
        }
      }
    }

    let unitIdColumn = null;
    if (mapping.unitIdColumn !== undefined && mapping.unitIdColumn !== null && mapping.unitIdColumn !== '') {
      if (typeof mapping.unitIdColumn !== 'string') {
        errors.push({
          code: 'INVALID_UNIT_ID_COLUMN',
          path: 'unitIdColumn',
          message: 'unitIdColumn must be a string column name when provided.'
        });
      } else if (!columnSet.has(mapping.unitIdColumn)) {
        errors.push({
          code: 'UNKNOWN_COLUMN',
          path: 'unitIdColumn',
          message: 'unitIdColumn "' + mapping.unitIdColumn + '" does not exist in dataset.'
        });
      } else if (usedColumns.has(mapping.unitIdColumn)) {
        errors.push({
          code: 'DUPLICATE_MAPPED_COLUMN',
          path: 'unitIdColumn',
          message: 'unitIdColumn "' + mapping.unitIdColumn + '" collides with another mapped column.'
        });
      } else {
        usedColumns.add(mapping.unitIdColumn);
        unitIdColumn = mapping.unitIdColumn;
      }
    }

    const population = validateOptionalStringField(mapping.population, 'population', errors);
    const period = validateOptionalStringField(mapping.period, 'period', errors);

    const hasStructuralErrors = errors.length > 0;
    if (hasStructuralErrors) {
      return {
        ok: false,
        errors,
        warnings,
        analysisData: null,
        summary: {
          rawSha256: dataset.rawSha256,
          format: dataset.format || null,
          designStructure,
          hasUnitIdColumn: Boolean(unitIdColumn),
          unitIdColumn,
          population,
          period,
          nTotal: dataset.rows.length,
          nUsed: 0,
          nTreated: 0,
          nControl: 0
        },
        mappingFingerprint: null
      };
    }

    // Build canonical layout-free, raw-row-free mappingFingerprint
    const canonicalCovariates = covariateSpecs
      .map((c) => ({ nodeId: c.nodeId, column: c.column, unit: c.unit }))
      .sort((a, b) => cmpStr(a.nodeId, b.nodeId));

    const mappingFingerprint = canonicalFingerprint(
      {
        rawSha256: dataset.rawSha256,
        designStructure,
        unitIdColumn,
        treatment: {
          nodeId: treatmentSpec.nodeId,
          column: treatmentSpec.column,
          treatedValue: treatedDef.text,
          controlValue: controlDef.text,
          unit: treatmentSpec.unit
        },
        outcome: {
          nodeId: outcomeSpec.nodeId,
          column: outcomeSpec.column,
          unit: outcomeSpec.unit
        },
        covariates: canonicalCovariates,
        population,
        period
      },
      1
    );

    // Row-level extraction & explicit exclusion audit (NO silent imputation, NO outlier deletion)
    const nTotal = dataset.rows.length;
    const Y = [];
    const T = [];
    const XCovs = [];
    const covariateNames = covariateSpecs.map((c) => c.nodeId);
    const covariateColumns = covariateSpecs.map((c) => c.column);

    const exclusions = {
      totalDropped: 0,
      byReason: {
        missing_unit_id: 0,
        missing_treatment: 0,
        unmapped_treatment_value: 0,
        missing_or_invalid_outcome: 0,
        missing_or_invalid_covariate: 0
      },
      byArm: {
        treated: {
          missing_or_invalid_outcome: 0,
          missing_or_invalid_covariate: 0,
          total: 0
        },
        control: {
          missing_or_invalid_outcome: 0,
          missing_or_invalid_covariate: 0,
          total: 0
        },
        unknown: {
          missing_unit_id: 0,
          missing_treatment: 0,
          unmapped_treatment_value: 0,
          total: 0
        }
      }
    };

    const armCountsRaw = { treated: 0, control: 0, unknown: 0 };
    let nTreated = 0;
    let nControl = 0;

    // Unit ID uniqueness and non-missingness check (never leaks raw ID values!)
    const seenUnitIds = unitIdColumn ? new Set() : null;
    const duplicatedUnitIds = unitIdColumn ? new Set() : null;
    let duplicateExtraRows = 0;
    let missingUnitIdRows = 0;

    for (let r = 0; r < nTotal; r += 1) {
      const row = dataset.rows[r];

      if (unitIdColumn !== null) {
        const rawUid = row[unitIdColumn];
        if (isMissingRaw(rawUid)) {
          missingUnitIdRows += 1;
          exclusions.byReason.missing_unit_id += 1;
          exclusions.byArm.unknown.missing_unit_id += 1;
          exclusions.byArm.unknown.total += 1;
          exclusions.totalDropped += 1;
          armCountsRaw.unknown += 1;
          continue;
        }
        const uidToken = canonicalNonMissingToken(rawUid);
        if (seenUnitIds.has(uidToken)) {
          duplicatedUnitIds.add(uidToken);
          duplicateExtraRows += 1;
        } else {
          seenUnitIds.add(uidToken);
        }
      }

      const rawT = row[treatmentSpec.column];
      if (isMissingRaw(rawT)) {
        exclusions.byReason.missing_treatment += 1;
        exclusions.byArm.unknown.missing_treatment += 1;
        exclusions.byArm.unknown.total += 1;
        exclusions.totalDropped += 1;
        armCountsRaw.unknown += 1;
        continue;
      }

      let tVal = null;
      let armKey = null;
      if (matchesCodeDef(rawT, treatedDef)) {
        tVal = 1;
        armKey = 'treated';
      } else if (matchesCodeDef(rawT, controlDef)) {
        tVal = 0;
        armKey = 'control';
      } else {
        exclusions.byReason.unmapped_treatment_value += 1;
        exclusions.byArm.unknown.unmapped_treatment_value += 1;
        exclusions.byArm.unknown.total += 1;
        exclusions.totalDropped += 1;
        armCountsRaw.unknown += 1;
        continue;
      }

      armCountsRaw[armKey] += 1;

      const parsedY = parseStrictNumber(row[outcomeSpec.column]);
      if (!parsedY.valid) {
        exclusions.byReason.missing_or_invalid_outcome += 1;
        exclusions.byArm[armKey].missing_or_invalid_outcome += 1;
        exclusions.byArm[armKey].total += 1;
        exclusions.totalDropped += 1;
        continue;
      }

      let covOk = true;
      const covRow = new Array(covariateSpecs.length);
      for (let k = 0; k < covariateSpecs.length; k += 1) {
        const parsedCov = parseStrictNumber(row[covariateSpecs[k].column]);
        if (!parsedCov.valid) {
          covOk = false;
          break;
        }
        covRow[k] = parsedCov.value;
      }

      if (!covOk) {
        exclusions.byReason.missing_or_invalid_covariate += 1;
        exclusions.byArm[armKey].missing_or_invalid_covariate += 1;
        exclusions.byArm[armKey].total += 1;
        exclusions.totalDropped += 1;
        continue;
      }

      Y.push(parsedY.value);
      T.push(tVal);
      XCovs.push(covRow);
      if (tVal === 1) nTreated += 1;
      else nControl += 1;
    }

    if (missingUnitIdRows > 0) {
      errors.push({
        code: 'MISSING_UNIT_ID',
        path: 'unitIdColumn',
        message: 'Found ' + missingUnitIdRows + ' row(s) with missing unit identifier in "' + unitIdColumn + '"; unitIdColumn must be non-missing and unique.'
      });
    }

    if (duplicatedUnitIds && duplicatedUnitIds.size > 0) {
      errors.push({
        code: 'DUPLICATE_UNIT_ID',
        path: 'unitIdColumn',
        message: 'Detected ' + duplicatedUnitIds.size + ' duplicate unit identifier(s) (' + duplicateExtraRows + ' extra row(s)) in "' + unitIdColumn + '"; v1 requires one independent row per unit.'
      });
    }

    if (nTreated === 0 || nControl === 0) {
      errors.push({
        code: 'MISSING_TREATMENT_ARM',
        path: 'treatment',
        message: 'Both treated and control arms must have usable rows (found treated=' + nTreated + ', control=' + nControl + ').'
      });
    } else if (nTreated < 2 || nControl < 2) {
      errors.push({
        code: 'INSUFFICIENT_ARM_SIZE',
        path: 'treatment',
        message: 'Each treatment arm requires at least 2 usable rows to estimate variance (found treated=' + nTreated + ', control=' + nControl + ').'
      });
    }

    if (exclusions.totalDropped > 0) {
      warnings.push({
        code: 'ROWS_EXCLUDED',
        path: 'rows',
        message: exclusions.totalDropped + ' of ' + nTotal + ' row(s) excluded due to missing or unmapped values (no silent imputation).'
      });
    }

    const nUsed = Y.length;

    const summary = {
      rawSha256: dataset.rawSha256,
      format: dataset.format || null,
      designStructure,
      hasUnitIdColumn: unitIdColumn !== null,
      unitIdColumn,
      treatment: {
        nodeId: treatmentSpec.nodeId,
        column: treatmentSpec.column,
        treatedValue: treatedDef.text,
        controlValue: controlDef.text,
        unit: treatmentSpec.unit
      },
      outcome: {
        nodeId: outcomeSpec.nodeId,
        column: outcomeSpec.column,
        unit: outcomeSpec.unit
      },
      covariates: covariateSpecs.map((c) => ({
        nodeId: c.nodeId,
        column: c.column,
        unit: c.unit
      })),
      population,
      period,
      nTotal,
      nUsed,
      nTreated,
      nControl,
      armCountsRaw,
      exclusions,
      duplicateUnitIdCount: duplicatedUnitIds ? duplicatedUnitIds.size : 0,
      mappingFingerprint
    };

    const ok = errors.length === 0;
    const analysisData = ok
      ? {
          Y,
          T,
          XCovs,
          covariateNames,
          covariateColumns,
          nTotal,
          nUsed,
          nTreated,
          nControl,
          armCountsRaw,
          exclusions
        }
      : null;

    return {
      ok,
      errors,
      warnings,
      analysisData,
      summary,
      mappingFingerprint
    };
  }

  /* =========================================================================
   * 7. Explicitly Synthetic Demo Dataset Generators
   * ========================================================================= */

  function makeSyntheticProvenance(rationale) {
    return {
      sourceType: 'assumption',
      citation: '',
      strength: 'low',
      rationale,
      updatedAt: null
    };
  }

  function createSyntheticRandomizedDataset() {
    const lines = ['unit_id,treatment,outcome'];
    let idx = 1;

    // 40 control rows (T = 0), eps alternating -1, +1 => Y = 9, 11, ...
    for (let i = 0; i < 40; i += 1) {
      const eps = i % 2 === 0 ? -1 : 1;
      const y = 10 + 3 * 0 + eps;
      lines.push('U' + String(idx).padStart(3, '0') + ',0,' + y);
      idx += 1;
    }

    // 40 treated rows (T = 1), eps alternating -1, +1 => Y = 12, 14, ...
    for (let i = 0; i < 40; i += 1) {
      const eps = i % 2 === 0 ? -1 : 1;
      const y = 10 + 3 * 1 + eps;
      lines.push('U' + String(idx).padStart(3, '0') + ',1,' + y);
      idx += 1;
    }

    const csv = lines.join('\n') + '\n';
    const dataset = parseCSV(csv);

    const model = {
      schemaVersion: 1,
      meta: {
        id: 'synthetic-randomized-demo',
        title: 'Synthetic Randomized Demo (T -> Y)',
        description:
          'Explicitly synthetic two-arm randomized demo DAG (40/arm, n=80). ' +
          'Distinct from the continuous ad-spend seed model.',
        createdAt: null,
        updatedAt: null
      },
      nodes: [
        {
          id: 'treatment',
          name: 'Assigned Treatment',
          role: 'intervention',
          unit: 'binary (0/1)',
          base: 0,
          observed: true,
          bounds: { min: 0, max: 1 },
          note: 'Synthetic randomized binary assignment (0 = control, 1 = treated).',
          provenance: makeSyntheticProvenance('Synthetic demo intervention node.')
        },
        {
          id: 'outcome',
          name: 'Primary Outcome',
          role: 'outcome',
          unit: 'outcome units',
          base: 10,
          observed: true,
          bounds: null,
          note: 'Synthetic continuous outcome generated by Y = 10 + 3*T + eps.',
          provenance: makeSyntheticProvenance('Synthetic demo outcome node.')
        }
      ],
      edges: [
        {
          id: 'e_treatment_outcome',
          from: 'treatment',
          to: 'outcome',
          transform: 'linear',
          coefficient: 0,
          bounds: null,
          note: 'Hypothesized causal link for empirical ATE estimation (structural coefficient left at 0; not auto-promoted).',
          provenance: makeSyntheticProvenance('Synthetic demo structural graph edge.'),
          empiricalReceipt: null,
          assumptionSnapshot: null
        }
      ],
      scenarios: [
        {
          id: 'reference',
          name: 'Reference',
          isReference: true,
          overrides: {}
        }
      ],
      layout: {
        positions: {
          treatment: { x: 240, y: 240 },
          outcome: { x: 640, y: 240 }
        },
        viewport: { zoom: 1, panX: 0, panY: 0 }
      },
      provenance: makeSyntheticProvenance(
        'Explicitly synthetic randomized demo model for testing and educational walkthroughs.'
      )
    };

    const mapping = {
      treatment: {
        nodeId: 'treatment',
        column: 'treatment',
        treatedValue: '1',
        controlValue: '0',
        unit: 'binary (0/1)'
      },
      outcome: {
        nodeId: 'outcome',
        column: 'outcome',
        unit: 'outcome units'
      },
      covariates: [],
      unitIdColumn: 'unit_id',
      designStructure: 'independent_units',
      population: 'Synthetic randomized demo units (n=80)',
      period: 'Synthetic demo period'
    };

    return {
      id: 'synthetic-randomized',
      label: 'Synthetic Randomized Trial (n=80, 40/arm)',
      isSyntheticDemo: true,
      csv,
      dataset,
      model,
      mapping,
      dgp: {
        trueATE: 3,
        expectedWelchSE: Math.sqrt(2 / 39),
        expectedDf: 78
      }
    };
  }

  function createSyntheticConfoundedDataset() {
    const lines = ['unit_id,confounder_z,treatment,outcome'];
    const cellSpec = [
      { z: 0, t: 0, count: 60 },
      { z: 0, t: 1, count: 20 },
      { z: 1, t: 0, count: 20 },
      { z: 1, t: 1, count: 60 }
    ];

    let idx = 1;
    for (let s = 0; s < cellSpec.length; s += 1) {
      const { z, t, count } = cellSpec[s];
      for (let i = 0; i < count; i += 1) {
        const eps = i % 2 === 0 ? -1 : 1;
        const y = 10 + 3 * t + 8 * z + eps;
        lines.push('C' + String(idx).padStart(3, '0') + ',' + z + ',' + t + ',' + y);
        idx += 1;
      }
    }

    const csv = lines.join('\n') + '\n';
    const dataset = parseCSV(csv);

    const model = {
      schemaVersion: 1,
      meta: {
        id: 'synthetic-confounded-demo',
        title: 'Synthetic Confounded Study (Z -> T, Z -> Y, T -> Y)',
        description:
          'Explicitly synthetic confounded observational demo DAG (n=160). ' +
          'Naive contrast is +7 while valid Z-adjusted ATE is +3.',
        createdAt: null,
        updatedAt: null
      },
      nodes: [
        {
          id: 'confounder_z',
          name: 'Baseline Confounder Z',
          role: 'context',
          unit: 'binary (0/1)',
          base: 0,
          observed: true,
          bounds: { min: 0, max: 1 },
          note: 'Observed pretreatment binary confounder affecting both treatment selection and outcome.',
          provenance: makeSyntheticProvenance('Synthetic demo confounder node.')
        },
        {
          id: 'treatment',
          name: 'Treatment',
          role: 'intervention',
          unit: 'binary (0/1)',
          base: 0,
          observed: true,
          bounds: { min: 0, max: 1 },
          note: 'Observed binary treatment (selected strongly by confounder_z).',
          provenance: makeSyntheticProvenance('Synthetic demo intervention node.')
        },
        {
          id: 'outcome',
          name: 'Outcome',
          role: 'outcome',
          unit: 'outcome units',
          base: 10,
          observed: true,
          bounds: null,
          note: 'Synthetic continuous outcome generated by Y = 10 + 3*T + 8*Z + eps.',
          provenance: makeSyntheticProvenance('Synthetic demo outcome node.')
        }
      ],
      edges: [
        {
          id: 'e_z_treatment',
          from: 'confounder_z',
          to: 'treatment',
          transform: 'linear',
          coefficient: 0,
          bounds: null,
          note: 'Confounder drives treatment assignment.',
          provenance: makeSyntheticProvenance('Synthetic demo confounding edge.'),
          empiricalReceipt: null,
          assumptionSnapshot: null
        },
        {
          id: 'e_z_outcome',
          from: 'confounder_z',
          to: 'outcome',
          transform: 'linear',
          coefficient: 0,
          bounds: null,
          note: 'Confounder directly affects outcome.',
          provenance: makeSyntheticProvenance('Synthetic demo confounding edge.'),
          empiricalReceipt: null,
          assumptionSnapshot: null
        },
        {
          id: 'e_treatment_outcome',
          from: 'treatment',
          to: 'outcome',
          transform: 'linear',
          coefficient: 0,
          bounds: null,
          note: 'Hypothesized causal link for empirical backdoor estimation (not auto-promoted).',
          provenance: makeSyntheticProvenance('Synthetic demo causal edge.'),
          empiricalReceipt: null,
          assumptionSnapshot: null
        }
      ],
      scenarios: [
        {
          id: 'reference',
          name: 'Reference',
          isReference: true,
          overrides: {}
        }
      ],
      layout: {
        positions: {
          confounder_z: { x: 440, y: 120 },
          treatment: { x: 240, y: 320 },
          outcome: { x: 640, y: 320 }
        },
        viewport: { zoom: 1, panX: 0, panY: 0 }
      },
      provenance: makeSyntheticProvenance(
        'Explicitly synthetic confounded demo model for backdoor estimation testing.'
      )
    };

    const mapping = {
      treatment: {
        nodeId: 'treatment',
        column: 'treatment',
        treatedValue: '1',
        controlValue: '0',
        unit: 'binary (0/1)'
      },
      outcome: {
        nodeId: 'outcome',
        column: 'outcome',
        unit: 'outcome units'
      },
      covariates: [
        {
          nodeId: 'confounder_z',
          column: 'confounder_z',
          unit: 'binary (0/1)'
        }
      ],
      unitIdColumn: 'unit_id',
      designStructure: 'independent_units',
      population: 'Synthetic confounded observational demo units (n=160)',
      period: 'Synthetic demo period'
    };

    return {
      id: 'synthetic-confounded',
      label: 'Synthetic Confounded Observational Study (n=160)',
      isSyntheticDemo: true,
      csv,
      dataset,
      model,
      mapping,
      dgp: {
        trueATE: 3,
        naiveContrast: 7,
        cellCounts: { '00': 60, '01': 20, '10': 20, '11': 60 }
      }
    };
  }

  const api = {
    LIMITS,
    FORBIDDEN_KEYS,
    sha256Hex,
    canonicalSerialize,
    canonicalFingerprint,
    parseStrictNumber,
    parseCSV,
    parseJSON,
    profileColumns,
    validateMapping,
    createSyntheticRandomizedDataset,
    createSyntheticConfoundedDataset
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CausalDataset = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
