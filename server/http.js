'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { openWorkspaceStore, StoreError, MAX_LIST_LIMIT } = require('./store.js');
const { createAuthService, timingSafeHexOrBuf } = require('./auth.js');
const { isPlainObject, isValidWorkspaceId, FORBIDDEN_KEYS, PROHIBITED_DATA_KEYS } = require('./validate.js');
const Copilot = require('../copilot-evidence.js');
const {
  createLocalCopilotAdapter,
  CopilotAdapterError,
  MAX_REQUEST_BYTES: MAX_COPILOT_BODY_BYTES
} = require('./copilot-adapter.js');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_LOGIN_BODY_BYTES = 4 * 1024; // 4 KiB
const WORKSPACE_ROUTE_RE = /^\/api\/v1\/workspaces\/([^/]+)$/;
const IF_MATCH_REV_RE = /^"?(?:W\/)?"?rev-(\d+)"?$/;

const SESSION_COOKIE_NAME = 'cf_session';
const PREAUTH_CSRF_COOKIE_NAME = 'cf_preauth_csrf';

const LOGIN_ALLOWED_KEYS = new Set(['username', 'password']);
const POST_ALLOWED_KEYS = new Set(['fromSeed', 'title', 'model']);
const PUT_ALLOWED_KEYS = new Set(['expectedRevision', 'title', 'model']);
const COPILOT_ASSIST_ALLOWED_KEYS = new Set(['workspaceId', 'intent', 'snapshotFingerprint', 'payload']);

// Explicit static asset allowlist (26 files): never serve DB, WAL/SHM, docs, tests, server/, or dotfiles.
const STATIC_ALLOWLIST = Object.freeze({
  '/': { file: 'index.html', mime: 'text/html; charset=utf-8', isHtml: true },
  '/index.html': { file: 'index.html', mime: 'text/html; charset=utf-8', isHtml: true },
  '/styles.css': { file: 'styles.css', mime: 'text/css; charset=utf-8' },
  '/engine.js': { file: 'engine.js', mime: 'application/javascript; charset=utf-8' },
  '/schema.js': { file: 'schema.js', mime: 'application/javascript; charset=utf-8' },
  '/causal-graph.js': { file: 'causal-graph.js', mime: 'application/javascript; charset=utf-8' },
  '/analysis.js': { file: 'analysis.js', mime: 'application/javascript; charset=utf-8' },
  '/workspace-store.js': { file: 'workspace-store.js', mime: 'application/javascript; charset=utf-8' },
  '/analytics-ui.js': { file: 'analytics-ui.js', mime: 'application/javascript; charset=utf-8' },
  '/dataset.js': { file: 'dataset.js', mime: 'application/javascript; charset=utf-8' },
  '/estimator.js': { file: 'estimator.js', mime: 'application/javascript; charset=utf-8' },
  '/optimizer.js': { file: 'optimizer.js', mime: 'application/javascript; charset=utf-8' },
  '/experiment.js': { file: 'experiment.js', mime: 'application/javascript; charset=utf-8' },
  '/decision-ui.js': { file: 'decision-ui.js', mime: 'application/javascript; charset=utf-8' },
  '/copilot-evidence.js': { file: 'copilot-evidence.js', mime: 'application/javascript; charset=utf-8' },
  '/copilot-ui.js': { file: 'copilot-ui.js', mime: 'application/javascript; charset=utf-8' },
  '/learning-cases.js': { file: 'learning-cases.js', mime: 'application/javascript; charset=utf-8' },
  '/learning-engine.js': { file: 'learning-engine.js', mime: 'application/javascript; charset=utf-8' },
  '/learning-ui.js': { file: 'learning-ui.js', mime: 'application/javascript; charset=utf-8' },
  '/motion.js': { file: 'motion.js', mime: 'application/javascript; charset=utf-8' },
  '/workspace-client.js': { file: 'workspace-client.js', mime: 'application/javascript; charset=utf-8' },
  '/app.js': { file: 'app.js', mime: 'application/javascript; charset=utf-8' },
  '/assets/divergence-mark.svg': { file: 'assets/divergence-mark.svg', mime: 'image/svg+xml' },
  '/assets/divergence-mark-oxford-mineral.svg': { file: 'assets/divergence-mark-oxford-mineral.svg', mime: 'image/svg+xml' },
  '/assets/divergence-mark-obsidian-aurora.svg': { file: 'assets/divergence-mark-obsidian-aurora.svg', mime: 'image/svg+xml' },
  '/assets/favicon-oxford-mineral.svg': { file: 'assets/favicon-oxford-mineral.svg', mime: 'image/svg+xml' },
  '/assets/favicon-obsidian-aurora.svg': { file: 'assets/favicon-obsidian-aurora.svg', mime: 'image/svg+xml' }
});

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return out;
  const parts = cookieHeader.split(';');
  for (let i = 0; i < parts.length; i += 1) {
    const idx = parts[i].indexOf('=');
    if (idx <= 0) continue;
    const key = parts[i].slice(0, idx).trim();
    const val = parts[i].slice(idx + 1).trim();
    if (key && !FORBIDDEN_KEYS.has(key)) {
      out[key] = val;
    }
  }
  return out;
}

function formatCookie(name, value, opts) {
  const attrs = [name + '=' + value, 'HttpOnly', 'SameSite=Strict', 'Path=/api/v1'];
  if (opts && opts.maxAge !== undefined) {
    attrs.push('Max-Age=' + opts.maxAge);
  }
  if (opts && opts.secure === true) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function computeIndexCsp(staticRoot) {
  let scriptHashDirective = '';
  try {
    const html = fs.readFileSync(path.join(staticRoot, 'index.html'), 'utf8');
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    if (match && match[1]) {
      const hash = crypto.createHash('sha256').update(match[1], 'utf8').digest('base64');
      scriptHashDirective = " 'sha256-" + hash + "'";
    }
  } catch (_err) {
    // Fallback cleanly without unsafe-inline.
  }
  return (
    "default-src 'self'; " +
    "script-src 'self'" + scriptHashDirective + '; ' +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; " +
    "connect-src 'self'; " +
    "object-src 'none'; " +
    "frame-ancestors 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'"
  );
}

function isAllowedHostHeader(hostHeader, listeningPort) {
  if (typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return false;
  const allowed = new Set([
    '127.0.0.1:' + listeningPort,
    'localhost:' + listeningPort
  ]);
  if (listeningPort === 80) {
    allowed.add('127.0.0.1');
    allowed.add('localhost');
  }
  return allowed.has(trimmed);
}

function isJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  return ct === 'application/json';
}

function checkAllowedTopLevelKeys(obj, allowedSet) {
  const keys = Object.getOwnPropertyNames(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (FORBIDDEN_KEYS.has(key)) {
      return { status: 422, code: 'PROTOTYPE_POLLUTION', message: 'Forbidden property "' + key + '" is not allowed.' };
    }
    if (PROHIBITED_DATA_KEYS.has(key)) {
      return { status: 422, code: 'PROHIBITED_DATA_PAYLOAD', message: 'Prohibited raw dataset or session property "' + key + '" is not allowed.' };
    }
    if (!allowedSet.has(key)) {
      return { status: 422, code: 'UNSUPPORTED_FIELD', message: 'Unsupported request field "' + key + '".' };
    }
  }
  return null;
}

function readJsonBody(req, maxBytes, opts) {
  const allowEmptyObject = Boolean(opts && opts.allowEmptyObject);
  return new Promise((resolve, reject) => {
    const declaredLen = req.headers['content-length'];
    if (declaredLen !== undefined) {
      const n = Number(declaredLen);
      if (Number.isFinite(n) && n > maxBytes) {
        req.resume();
        reject(new StoreError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds maximum allowed size of ' + maxBytes + ' bytes.'));
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new StoreError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds maximum allowed size of ' + maxBytes + ' bytes.'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        if (allowEmptyObject) {
          resolve({});
          return;
        }
        reject(new StoreError(400, 'INVALID_JSON', 'Request body must be valid JSON.'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (_err) {
        reject(new StoreError(400, 'INVALID_JSON', 'Malformed JSON request body.'));
        return;
      }
      if (!isPlainObject(parsed)) {
        reject(new StoreError(400, 'INVALID_REQUEST', 'JSON request body must be an object.'));
        return;
      }
      resolve(parsed);
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new StoreError(400, 'REQUEST_READ_ERROR', 'Failed to read request body.'));
    });
  });
}

function createAppServer(options) {
  const opts = isPlainObject(options) ? options : {};
  if (!opts.store) {
    throw new Error('createAppServer requires a store instance.');
  }
  const store = opts.store;
  const auth = opts.auth || createAuthService(store, opts.authOptions);
  const copilotAdapter = opts.copilotAdapter || createLocalCopilotAdapter(opts.copilotOptions);
  const staticRoot = path.resolve(opts.staticRoot || path.join(__dirname, '..'));
  const maxBodyBytes = typeof opts.maxBodyBytes === 'number' && opts.maxBodyBytes > 0 ? opts.maxBodyBytes : MAX_BODY_BYTES;
  const secureCookies = opts.secureCookies === true;
  const logger = typeof opts.logger === 'function'
    ? opts.logger
    : (line) => {
      process.stdout.write(line + '\n');
    };

  const htmlCsp = computeIndexCsp(staticRoot);
  const svgCsp = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  const permissionsPolicy = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

  function setBaseSecurityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', permissionsPolicy);
  }

  function sendJson(res, status, payload, extraHeaders) {
    setBaseSecurityHeaders(res);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        res.setHeader(k, v);
      }
    }
    const body = JSON.stringify(payload);
    res.writeHead(status);
    res.end(body);
  }

  function sendError(res, status, code, message, details, extraHeaders) {
    const errObj = { code, message };
    if (details !== undefined && details !== null) {
      errObj.details = details;
    }
    sendJson(res, status, { error: errObj }, extraHeaders);
  }

  function validateOriginAndFetchSite(req, pathname) {
    const hostHeader = req.headers.host;
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const expectedOrigin = 'http://' + String(hostHeader || '').trim().toLowerCase();
      if (String(originHeader).trim().toLowerCase() !== expectedOrigin) {
        return { status: 403, code: 'FORBIDDEN_ORIGIN', message: 'Cross-origin and null-origin requests are not allowed.' };
      }
    }

    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined) {
      const normalized = String(fetchSite).trim().toLowerCase();
      const isApi = pathname.startsWith('/api/');
      if (normalized !== 'same-origin' && normalized !== 'none') {
        if (isApi) {
          return { status: 403, code: 'FORBIDDEN_ORIGIN', message: 'Cross-site API requests are not allowed.' };
        }
        const fetchMode = String(req.headers['sec-fetch-mode'] || '').trim().toLowerCase();
        const fetchDest = String(req.headers['sec-fetch-dest'] || '').trim().toLowerCase();
        const isTopDoc = (pathname === '/' || pathname === '/index.html') && fetchMode === 'navigate' && fetchDest === 'document';
        if (!isTopDoc) {
          return { status: 403, code: 'FORBIDDEN_ORIGIN', message: 'Cross-site subresource requests are not allowed.' };
        }
      }
    }

    return null;
  }

  function resolveSessionFromRequest(req, touchIdle) {
    const cookies = parseCookies(req.headers.cookie || '');
    const rawToken = cookies[SESSION_COOKIE_NAME] || '';
    if (!rawToken) return { rawToken: '', session: null, cookies };
    const session = auth.getSession(rawToken, { touchIdle: Boolean(touchIdle) });
    return { rawToken, session, cookies };
  }

  function verifySessionCsrf(req, session) {
    const headerToken = typeof req.headers['x-counterfactual-csrf'] === 'string'
      ? req.headers['x-counterfactual-csrf'].trim()
      : '';
    if (!timingSafeHexOrBuf(headerToken, session.csrfToken)) {
      return { status: 403, code: 'CSRF_TOKEN_INVALID', message: 'Missing or invalid session CSRF token.' };
    }
    return null;
  }

  function verifyLoginCsrf(req, cookies, activeSession) {
    const headerToken = typeof req.headers['x-counterfactual-csrf'] === 'string'
      ? req.headers['x-counterfactual-csrf'].trim()
      : '';
    if (headerToken.length !== 64 || !/^[0-9a-f]{64}$/.test(headerToken)) {
      return { status: 403, code: 'CSRF_TOKEN_INVALID', message: 'Missing or invalid login CSRF token.' };
    }
    const preAuthCookie = cookies[PREAUTH_CSRF_COOKIE_NAME] || '';
    if (preAuthCookie && timingSafeHexOrBuf(headerToken, preAuthCookie)) {
      return null;
    }
    if (activeSession && timingSafeHexOrBuf(headerToken, activeSession.csrfToken)) {
      return null;
    }
    return { status: 403, code: 'CSRF_TOKEN_INVALID', message: 'Missing or invalid login CSRF token.' };
  }

  function serveStaticAsset(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed for static asset.', null, { Allow: 'GET, HEAD' });
      return;
    }
    const entry = Object.prototype.hasOwnProperty.call(STATIC_ALLOWLIST, pathname)
      ? STATIC_ALLOWLIST[pathname]
      : null;
    if (!entry) {
      sendError(res, 404, 'NOT_FOUND', 'Resource not found.');
      return;
    }

    const fullPath = path.resolve(staticRoot, entry.file);
    if (!fullPath.startsWith(staticRoot + path.sep) && fullPath !== staticRoot) {
      sendError(res, 404, 'NOT_FOUND', 'Resource not found.');
      return;
    }
    if (!fs.existsSync(fullPath)) {
      sendError(res, 404, 'NOT_FOUND', 'Resource not found.');
      return;
    }

    const data = fs.readFileSync(fullPath);
    setBaseSecurityHeaders(res);
    res.setHeader('Content-Type', entry.mime);
    res.setHeader('Cache-Control', 'no-cache');
    if (entry.isHtml) {
      res.setHeader('Content-Security-Policy', htmlCsp);
    } else if (entry.mime === 'image/svg+xml') {
      res.setHeader('Content-Security-Policy', svgCsp);
    }
    res.writeHead(200);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_err) {
      sendError(res, 400, 'INVALID_URL', 'Malformed request URL.');
      return;
    }
    const pathname = parsedUrl.pathname;

    res.on('finish', () => {
      try {
        const ms = Date.now() - startedAt;
        logger(JSON.stringify({
          ts: new Date().toISOString(),
          method: req.method,
          path: pathname,
          status: res.statusCode,
          ms
        }));
      } catch (_ignore) {
        // Never crash on logger failure.
      }
    });

    try {
      const addr = server.address();
      const listeningPort = addr && typeof addr === 'object' ? addr.port : DEFAULT_PORT;

      if (!isAllowedHostHeader(req.headers.host, listeningPort)) {
        sendError(res, 403, 'FORBIDDEN_HOST', 'Untrusted Host header.');
        return;
      }

      if (req.method === 'OPTIONS') {
        sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Cross-origin preflight requests are not allowed.');
        return;
      }

      const originErr = validateOriginAndFetchSite(req, pathname);
      if (originErr) {
        sendError(res, originErr.status, originErr.code, originErr.message);
        return;
      }

      if ((req.url || '').includes('..') || pathname.includes('..') || pathname.includes('\\')) {
        sendError(res, 404, 'NOT_FOUND', 'Resource not found.');
        return;
      }

      if (!pathname.startsWith('/api/')) {
        serveStaticAsset(req, res, pathname);
        return;
      }

      // --- Public minimal health ---
      if (pathname === '/api/v1/health') {
        if (req.method !== 'GET') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          service: 'counterfactual',
          apiVersion: 1,
          schemaVersion: 1,
          storage: 'sqlite',
          mode: 'local-authenticated'
        });
        return;
      }

      // --- CSRF token issuance (session-bound if authenticated, pre-auth cookie if unauthenticated) ---
      if (pathname === '/api/v1/csrf') {
        if (req.method !== 'GET') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET' });
          return;
        }
        const { session } = resolveSessionFromRequest(req, false);
        if (session) {
          sendJson(res, 200, { csrfToken: session.csrfToken, scope: 'session' });
          return;
        }
        const preAuthToken = crypto.randomBytes(32).toString('hex');
        sendJson(
          res,
          200,
          { csrfToken: preAuthToken, scope: 'preauth' },
          { 'Set-Cookie': formatCookie(PREAUTH_CSRF_COOKIE_NAME, preAuthToken, { secure: secureCookies }) }
        );
        return;
      }

      // --- Passive auth session inspection (does NOT extend idle expiry) ---
      if (pathname === '/api/v1/auth/session') {
        if (req.method !== 'GET') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET' });
          return;
        }
        const { session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendJson(res, 200, { authenticated: false, user: null });
          return;
        }
        sendJson(res, 200, {
          authenticated: true,
          user: session.user,
          session: {
            expiresAt: session.expiresAt,
            idleExpiresAt: session.idleExpiresAt
          }
        });
        return;
      }

      // --- Login (pre-auth CSRF + JSON bounds validated BEFORE throttle & scrypt) ---
      if (pathname === '/api/v1/auth/login') {
        if (req.method !== 'POST') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'POST' });
          return;
        }
        if (!isJsonContentType(req)) {
          sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
          return;
        }
        const { rawToken, session: existingSession, cookies } = resolveSessionFromRequest(req, false);
        const csrfErr = verifyLoginCsrf(req, cookies, existingSession);
        if (csrfErr) {
          sendError(res, csrfErr.status, csrfErr.code, csrfErr.message);
          return;
        }
        const body = await readJsonBody(req, MAX_LOGIN_BODY_BYTES);
        const keyErr = checkAllowedTopLevelKeys(body, LOGIN_ALLOWED_KEYS);
        if (keyErr) {
          sendError(res, keyErr.status, keyErr.code, keyErr.message);
          return;
        }
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          sendError(res, 422, 'INVALID_CREDENTIALS_INPUT', 'Username and password must be strings.');
          return;
        }
        if (body.username.length > 64 || body.password.length > 128) {
          sendError(res, 422, 'INVALID_CREDENTIALS_INPUT', 'Username or password exceeds allowed length.');
          return;
        }

        const result = await auth.authenticate({
          username: body.username,
          password: body.password,
          priorSessionToken: existingSession ? rawToken : null
        });

        sendJson(
          res,
          200,
          {
            authenticated: true,
            user: result.user,
            session: result.session,
            csrfToken: result.csrfToken
          },
          {
            'Set-Cookie': [
              formatCookie(SESSION_COOKIE_NAME, result.token, { secure: secureCookies }),
              formatCookie(PREAUTH_CSRF_COOKIE_NAME, '', { maxAge: 0, secure: secureCookies })
            ]
          }
        );
        return;
      }

      // --- Logout (authenticated + session CSRF + JSON Content-Type) ---
      if (pathname === '/api/v1/auth/logout') {
        if (req.method !== 'POST') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'POST' });
          return;
        }
        if (!isJsonContentType(req)) {
          sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
          return;
        }
        const { rawToken, session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to manage your session.');
          return;
        }
        const csrfErr = verifySessionCsrf(req, session);
        if (csrfErr) {
          sendError(res, csrfErr.status, csrfErr.code, csrfErr.message);
          return;
        }
        await readJsonBody(req, MAX_LOGIN_BODY_BYTES, { allowEmptyObject: true });
        auth.revokeSession(rawToken);
        sendJson(
          res,
          200,
          { authenticated: false },
          {
            'Set-Cookie': [
              formatCookie(SESSION_COOKIE_NAME, '', { maxAge: 0, secure: secureCookies }),
              formatCookie(PREAUTH_CSRF_COOKIE_NAME, '', { maxAge: 0, secure: secureCookies })
            ]
          }
        );
        return;
      }

      // --- Protected Owner-Scoped Workspaces Collection ---
      if (pathname === '/api/v1/workspaces') {
        if (req.method !== 'GET' && req.method !== 'POST') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET, POST' });
          return;
        }
        const { rawToken, session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to access server workspaces.');
          return;
        }

        if (req.method === 'GET') {
          auth.touchSession(rawToken);
          const limitRaw = parsedUrl.searchParams.get('limit');
          const listOpts = {};
          if (limitRaw !== null) {
            if (!/^\d+$/.test(limitRaw)) {
              sendError(res, 400, 'INVALID_QUERY', 'limit must be an integer between 1 and ' + MAX_LIST_LIMIT + '.');
              return;
            }
            listOpts.limit = Number(limitRaw);
          }
          const result = store.listWorkspaces(session.accountId, listOpts);
          sendJson(res, 200, result);
          return;
        }

        // POST /api/v1/workspaces (touch idle only after MIME and CSRF checks pass)
        if (!isJsonContentType(req)) {
          sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
          return;
        }
        const csrfErr = verifySessionCsrf(req, session);
        if (csrfErr) {
          sendError(res, csrfErr.status, csrfErr.code, csrfErr.message);
          return;
        }
        auth.touchSession(rawToken);
        const body = await readJsonBody(req, maxBodyBytes);
        const keyErr = checkAllowedTopLevelKeys(body, POST_ALLOWED_KEYS);
        if (keyErr) {
          sendError(res, keyErr.status, keyErr.code, keyErr.message);
          return;
        }
        const created = store.createWorkspace(session.accountId, body, {
          sessionTokenHash: session.tokenHash,
          nowMs: auth._now()
        });
        sendJson(res, 201, created, {
          Location: '/api/v1/workspaces/' + created.workspace.id,
          ETag: '"rev-' + created.workspace.revision + '"'
        });
        return;
      }

      // --- Protected Owner-Scoped Single Workspace ---
      const wsMatch = pathname.match(WORKSPACE_ROUTE_RE);
      if (wsMatch) {
        if (req.method !== 'GET' && req.method !== 'PUT') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET, PUT' });
          return;
        }
        const { rawToken, session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to access server workspaces.');
          return;
        }

        let workspaceId;
        try {
          workspaceId = decodeURIComponent(wsMatch[1]);
        } catch (_err) {
          sendError(res, 400, 'INVALID_WORKSPACE_ID', 'Invalid workspace ID encoding.');
          return;
        }
        if (!isValidWorkspaceId(workspaceId)) {
          sendError(res, 400, 'INVALID_WORKSPACE_ID', 'Workspace ID format is invalid.');
          return;
        }

        if (req.method === 'GET') {
          auth.touchSession(rawToken);
          const ws = store.getWorkspace(session.accountId, workspaceId);
          if (!ws) {
            sendError(res, 404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
            return;
          }
          sendJson(res, 200, { workspace: ws }, { ETag: '"rev-' + ws.revision + '"' });
          return;
        }

        // PUT /api/v1/workspaces/:id (touch idle only after MIME and CSRF checks pass)
        if (!isJsonContentType(req)) {
          sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
          return;
        }
        const csrfErr = verifySessionCsrf(req, session);
        if (csrfErr) {
          sendError(res, csrfErr.status, csrfErr.code, csrfErr.message);
          return;
        }
        auth.touchSession(rawToken);
        const body = await readJsonBody(req, maxBodyBytes);
        const keyErr = checkAllowedTopLevelKeys(body, PUT_ALLOWED_KEYS);
        if (keyErr) {
          sendError(res, keyErr.status, keyErr.code, keyErr.message);
          return;
        }

        if (req.headers['if-match'] !== undefined) {
          const m = String(req.headers['if-match']).trim().match(IF_MATCH_REV_RE);
          const headerRev = m ? Number(m[1]) : NaN;
          if (!m || !Number.isInteger(headerRev) || headerRev < 1) {
            sendError(res, 400, 'INVALID_REVISION', 'If-Match header must use format "rev-<positive-integer>".');
            return;
          }
          if (body.expectedRevision === undefined) {
            body.expectedRevision = headerRev;
          } else if (body.expectedRevision !== headerRev) {
            sendError(res, 400, 'INVALID_REVISION', 'If-Match header disagrees with body expectedRevision.');
            return;
          }
        }

        const updated = store.updateWorkspace(session.accountId, workspaceId, body, {
          sessionTokenHash: session.tokenHash,
          nowMs: auth._now()
        });
        sendJson(res, 200, updated, { ETag: '"rev-' + updated.workspace.revision + '"' });
        return;
      }

      // --- Protected Optional Local Model Copilot Status (Passive, zero outbound probes) ---
      if (pathname === '/api/v1/copilot/status') {
        if (req.method !== 'GET') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'GET' });
          return;
        }
        const { session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to check local model copilot status.');
          return;
        }
        sendJson(res, 200, copilotAdapter.getStatus());
        return;
      }

      // --- Protected Optional Local Model Copilot Assist (Session CSRF + Owner Scope + Strict Allowlist) ---
      if (pathname === '/api/v1/copilot/assist') {
        if (req.method !== 'POST') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', null, { Allow: 'POST' });
          return;
        }
        if (!isJsonContentType(req)) {
          sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
          return;
        }
        const { rawToken, session } = resolveSessionFromRequest(req, false);
        if (!session) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to use local model assist.');
          return;
        }
        const csrfErr = verifySessionCsrf(req, session);
        if (csrfErr) {
          sendError(res, csrfErr.status, csrfErr.code, csrfErr.message);
          return;
        }
        const body = await readJsonBody(req, MAX_COPILOT_BODY_BYTES);
        const keyErr = checkAllowedTopLevelKeys(body, COPILOT_ASSIST_ALLOWED_KEYS);
        if (keyErr) {
          sendError(res, keyErr.status, keyErr.code, keyErr.message);
          return;
        }
        if (body.workspaceId !== undefined && body.workspaceId !== null) {
          if (typeof body.workspaceId !== 'string' || !isValidWorkspaceId(body.workspaceId)) {
            sendError(res, 400, 'INVALID_WORKSPACE_ID', 'Workspace ID format is invalid.');
            return;
          }
        }
        if (typeof body.intent !== 'string' || typeof body.snapshotFingerprint !== 'string') {
          sendError(res, 422, 'INVALID_COPILOT_PAYLOAD', 'intent and snapshotFingerprint are required.');
          return;
        }
        const payloadCheck = Copilot.validateModelPayload(body.payload);
        if (!payloadCheck.ok) {
          sendError(res, 422, payloadCheck.code, payloadCheck.message);
          return;
        }
        if (body.intent !== body.payload.intent || body.snapshotFingerprint !== body.payload.snapshotFingerprint) {
          sendError(res, 422, 'INVALID_COPILOT_PAYLOAD', 'Top-level intent and snapshotFingerprint must match payload.');
          return;
        }
        // Owner-scoped workspace verification (workspaceId is NEVER sent to the model provider)
        if (body.workspaceId) {
          const ownedWs = store.getWorkspace(session.accountId, body.workspaceId);
          if (!ownedWs) {
            sendError(res, 404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
            return;
          }
        }

        const ac = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) ac.abort();
        };
        res.on('close', onClose);
        let assistResult;
        try {
          assistResult = await copilotAdapter.assist(session.accountId, body.payload, {
            signal: ac.signal,
            onDispatch: () => auth.touchSession(rawToken)
          });
        } finally {
          res.removeListener('close', onClose);
        }

        // Post-upstream re-verification: reject if session was revoked/disabled mid-flight
        const postCheck = resolveSessionFromRequest(req, false);
        if (!postCheck.session || postCheck.session.accountId !== session.accountId) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Session is no longer active.');
          return;
        }
        sendJson(res, 200, assistResult);
        return;
      }

      sendError(res, 404, 'NOT_FOUND', 'API endpoint not found.');
    } catch (err) {
      if (err instanceof CopilotAdapterError) {
        if (err.code === 'REQUEST_CANCELLED' && (res.writableEnded || res.destroyed)) return;
        const extra = err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : null;
        sendError(res, err.status, err.code, err.message, null, extra);
        return;
      }
      if (err instanceof StoreError) {
        const extra = {};
        if (err.status === 429 && err.details && Number.isFinite(err.details.retryAfter)) {
          extra['Retry-After'] = String(err.details.retryAfter);
        } else if (err.status === 503) {
          extra['Retry-After'] = '2';
        }
        sendError(res, err.status, err.code, err.message, err.details, Object.keys(extra).length ? extra : null);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'An internal server error occurred.');
    }
  });

  server.maxConnections = 128;
  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;

  return { server, auth, copilotAdapter };
}

function startLocalServer(options) {
  const opts = isPlainObject(options) ? options : {};
  const host = opts.host !== undefined && opts.host !== '' ? String(opts.host).trim() : DEFAULT_HOST;
  if (host !== '127.0.0.1') {
    return Promise.reject(
      new Error('Counterfactual only allows loopback bind host 127.0.0.1 (received "' + host + '").')
    );
  }
  const port = opts.port !== undefined ? Number(opts.port) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.reject(new Error('PORT must be an integer between 0 and 65535.'));
  }

  const store = opts.store || openWorkspaceStore({ dbPath: opts.dbPath });
  const ownsStore = !opts.store;
  const auth = opts.auth || createAuthService(store, opts.authOptions);
  const { server, copilotAdapter } = createAppServer({
    store,
    auth,
    copilotAdapter: opts.copilotAdapter,
    copilotOptions: opts.copilotOptions,
    staticRoot: opts.staticRoot,
    maxBodyBytes: opts.maxBodyBytes,
    secureCookies: opts.secureCookies,
    logger: opts.logger
  });

  return new Promise((resolve, reject) => {
    const onErr = (err) => {
      if (ownsStore) store.close();
      reject(err);
    };
    server.once('error', onErr);
    server.listen(port, host, () => {
      server.removeListener('error', onErr);
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : port;
      copilotAdapter.setSelfPort(actualPort);
      let closePromise = null;
      resolve({
        host,
        port: actualPort,
        url: 'http://' + host + ':' + actualPort,
        store,
        auth,
        copilotAdapter,
        server,
        close() {
          if (closePromise) return closePromise;
          closePromise = new Promise((done) => {
            server.close(() => {
              if (ownsStore) store.close();
              done();
            });
            if (typeof server.closeIdleConnections === 'function') {
              server.closeIdleConnections();
            }
          });
          return closePromise;
        }
      });
    });
  });
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  MAX_BODY_BYTES,
  MAX_LOGIN_BODY_BYTES,
  STATIC_ALLOWLIST,
  createAppServer,
  startLocalServer
};
