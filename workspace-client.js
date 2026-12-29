/* Counterfactual authenticated local workspace API client & identity-safe autosave queue.
 * Zero-dependency UMD module (browser global: CausalWorkspaceClient, Node: module.exports). */
(function (root) {
  'use strict';

  class ClientError extends Error {
    constructor(status, code, message, details) {
      super(message || 'Workspace request failed');
      this.name = 'ClientError';
      this.status = typeof status === 'number' ? status : 0;
      this.code = code || 'REQUEST_FAILED';
      this.details = details !== undefined ? details : null;
      this.isConflict = this.status === 409 && this.code === 'REVISION_CONFLICT';
      this.isUnauthenticated = this.status === 401;
      this.isTransient = this.status === 0 || this.status >= 500;
    }
  }

  function getRuntimeMode(documentObj) {
    const doc = documentObj || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.querySelector !== 'function') return 'local-server';
    try {
      const meta = doc.querySelector('meta[name="counterfactual-runtime-mode"]');
      const raw = meta && typeof meta.getAttribute === 'function' ? meta.getAttribute('content') : '';
      const norm = String(raw || '').trim().toLowerCase();
      return norm === 'static-offline' ? 'static-offline' : 'local-server';
    } catch (_err) {
      return 'local-server';
    }
  }

  function extractLoopbackHostname(locationObj) {
    if (!locationObj || typeof locationObj !== 'object') return '';
    if (typeof locationObj.hostname === 'string' && locationObj.hostname.trim()) {
      return locationObj.hostname.trim().toLowerCase();
    }
    if (typeof locationObj.origin === 'string' && locationObj.origin.trim() && locationObj.origin !== 'null') {
      const m = locationObj.origin.trim().match(/^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i);
      if (m && m[1]) return m[1].toLowerCase();
    }
    return '';
  }

  function canProbeServer(locationObj, documentObj) {
    if (getRuntimeMode(documentObj) === 'static-offline') return false;
    if (!locationObj || typeof locationObj.protocol !== 'string') return false;
    if (locationObj.protocol !== 'http:') return false;
    const host = extractLoopbackHostname(locationObj);
    return host === '127.0.0.1' || host === 'localhost';
  }

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function isJsonContentTypeHeader(res) {
    const ct = res && res.headers && typeof res.headers.get === 'function'
      ? String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      : '';
    return ct === 'application/json';
  }

  function createClient(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const fetchImpl = typeof opts.fetchImpl === 'function'
      ? opts.fetchImpl
      : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    const baseUrl = typeof opts.baseUrl === 'string' ? opts.baseUrl.replace(/\/+$/, '') : '';

    let identityEpoch = 0;
    let principalId = null;
    let csrfToken = null;
    let csrfPrincipalId = null;
    const activeControllers = new Set();

    function abortInFlight() {
      for (const ctrl of activeControllers) {
        try {
          ctrl.abort();
        } catch (_ignore) {
          // Ignore abort error
        }
      }
      activeControllers.clear();
    }

    function setIdentity(user, sessionCsrf) {
      const nextId = user && typeof user.id === 'string' ? user.id : null;
      if (nextId !== principalId) {
        abortInFlight();
        identityEpoch += 1;
        principalId = nextId;
        csrfToken = null;
        csrfPrincipalId = null;
      }
      if (nextId && typeof sessionCsrf === 'string' && sessionCsrf) {
        csrfToken = sessionCsrf;
        csrfPrincipalId = nextId;
      }
      return identityEpoch;
    }

    function clearIdentity() {
      abortInFlight();
      identityEpoch += 1;
      principalId = null;
      csrfToken = null;
      csrfPrincipalId = null;
      return identityEpoch;
    }

    async function rawFetchJson(method, apiPath, bodyObj, extraHeaders, fetchOpts) {
      if (!fetchImpl) {
        throw new ClientError(0, 'FETCH_UNAVAILABLE', 'Fetch API is not available in this environment.');
      }
      const headers = Object.assign({ Accept: 'application/json' }, extraHeaders || {});
      const init = {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers
      };
      if (bodyObj !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(bodyObj);
      }

      let ctrl = null;
      const trackAbort = !(fetchOpts && fetchOpts.noAbortTrack);
      const externalSignal = fetchOpts && fetchOpts.signal ? fetchOpts.signal : null;
      if (externalSignal && externalSignal.aborted) {
        throw new ClientError(0, 'REQUEST_ABORTED', 'Request cancelled due to user cancel, identity, or workspace change.');
      }
      let onExtAbort = null;
      if ((trackAbort || externalSignal) && typeof AbortController === 'function') {
        ctrl = new AbortController();
        init.signal = ctrl.signal;
        if (trackAbort) activeControllers.add(ctrl);
        if (externalSignal) {
          onExtAbort = () => ctrl.abort();
          externalSignal.addEventListener('abort', onExtAbort, { once: true });
        }
      }

      let res;
      try {
        res = await fetchImpl(baseUrl + apiPath, init);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw new ClientError(0, 'REQUEST_ABORTED', 'Request cancelled due to user cancel, identity, or workspace change.');
        }
        throw new ClientError(0, 'NETWORK_ERROR', 'Unable to reach the local Counterfactual server.');
      } finally {
        if (ctrl && trackAbort) activeControllers.delete(ctrl);
        if (externalSignal && onExtAbort) {
          try { externalSignal.removeEventListener('abort', onExtAbort); } catch (_e) {}
        }
      }

      if (res && res.redirected === true) {
        throw new ClientError(0, 'UNEXPECTED_REDIRECT', 'Unexpected redirect received from API endpoint.');
      }

      let parsed = null;
      let rawText = '';
      try {
        rawText = await res.text();
        if (rawText && rawText.trim()) {
          parsed = JSON.parse(rawText);
        }
      } catch (_ignore) {
        parsed = null;
      }

      if (!res.ok) {
        const errInfo = parsed && parsed.error && typeof parsed.error === 'object' ? parsed.error : null;
        throw new ClientError(
          res.status,
          (errInfo && errInfo.code) || ('HTTP_' + res.status),
          (errInfo && errInfo.message) || ('Request failed with status ' + res.status),
          errInfo ? errInfo.details : null
        );
      }

      if (!isJsonContentTypeHeader(res) || !parsed || typeof parsed !== 'object') {
        throw new ClientError(0, 'INVALID_RESPONSE', 'Server returned a non-JSON or malformed API response.');
      }

      return parsed;
    }

    async function probeHealth() {
      if (!fetchImpl) return { available: false };
      try {
        const data = await rawFetchJson('GET', '/api/v1/health', undefined, null, { noAbortTrack: true });
        if (
          data &&
          data.ok === true &&
          data.service === 'counterfactual' &&
          data.apiVersion === 1
        ) {
          return {
            available: true,
            apiVersion: data.apiVersion,
            schemaVersion: data.schemaVersion || 1,
            storage: data.storage || 'sqlite',
            mode: data.mode || 'local-authenticated'
          };
        }
        return { available: false };
      } catch (_err) {
        return { available: false };
      }
    }

    async function getSession() {
      const data = await rawFetchJson('GET', '/api/v1/auth/session', undefined, null, { noAbortTrack: true });
      if (data && data.authenticated === true && data.user && typeof data.user.id === 'string') {
        return {
          authenticated: true,
          user: data.user,
          session: data.session || null
        };
      }
      return { authenticated: false, user: null, session: null };
    }

    async function fetchCsrf() {
      const data = await rawFetchJson('GET', '/api/v1/csrf', undefined, null, { noAbortTrack: true });
      if (!data || typeof data.csrfToken !== 'string' || !data.csrfToken) {
        throw new ClientError(500, 'CSRF_FETCH_FAILED', 'Server did not return a valid CSRF token.');
      }
      return {
        csrfToken: data.csrfToken,
        scope: data.scope === 'session' ? 'session' : 'preauth'
      };
    }

    async function ensureSessionCsrf(expectedPrincipalId, forceRefresh) {
      if (!expectedPrincipalId) {
        throw new ClientError(401, 'UNAUTHENTICATED', 'Sign in to perform this action.');
      }
      if (!forceRefresh && csrfToken && csrfPrincipalId === expectedPrincipalId) {
        return csrfToken;
      }
      const res = await fetchCsrf();
      if (res.scope !== 'session') {
        throw new ClientError(401, 'UNAUTHENTICATED', 'Session expired. Sign in again.');
      }
      csrfToken = res.csrfToken;
      csrfPrincipalId = expectedPrincipalId;
      return csrfToken;
    }

    async function login(username, password) {
      const csrfRes = await fetchCsrf();
      const data = await rawFetchJson(
        'POST',
        '/api/v1/auth/login',
        { username, password },
        { 'X-Counterfactual-CSRF': csrfRes.csrfToken },
        { noAbortTrack: true }
      );
      if (!data || data.authenticated !== true || !data.user || typeof data.user.id !== 'string' || !data.csrfToken) {
        throw new ClientError(0, 'INVALID_RESPONSE', 'Malformed login response.');
      }
      abortInFlight();
      identityEpoch += 1;
      principalId = data.user.id;
      csrfToken = data.csrfToken;
      csrfPrincipalId = data.user.id;
      return {
        authenticated: true,
        user: data.user,
        session: data.session || null,
        csrfToken: data.csrfToken,
        identityEpoch
      };
    }

    async function logout() {
      const reqPrincipal = principalId;
      let token = csrfToken && csrfPrincipalId === reqPrincipal ? csrfToken : null;
      if (!token && reqPrincipal) {
        try {
          token = await ensureSessionCsrf(reqPrincipal, true);
        } catch (_ignore) {
          token = null;
        }
      }
      try {
        if (token) {
          await rawFetchJson(
            'POST',
            '/api/v1/auth/logout',
            {},
            { 'X-Counterfactual-CSRF': token },
            { noAbortTrack: true }
          );
        }
      } finally {
        clearIdentity();
      }
      return { authenticated: false, identityEpoch };
    }

    async function mutateAuthenticated(method, apiPath, bodyObj, extraHeaders, fetchOpts) {
      const reqEpoch = identityEpoch;
      const reqPrincipal = principalId;
      if (!reqPrincipal) {
        throw new ClientError(401, 'UNAUTHENTICATED', 'Sign in to perform this action.');
      }

      const token = await ensureSessionCsrf(reqPrincipal, false);
      if (identityEpoch !== reqEpoch || principalId !== reqPrincipal) {
        throw new ClientError(409, 'IDENTITY_CHANGED', 'Account session changed before request could be sent.');
      }

      const headers = Object.assign({}, extraHeaders || {}, {
        'X-Counterfactual-CSRF': token
      });

      try {
        return await rawFetchJson(method, apiPath, bodyObj, headers, fetchOpts);
      } catch (err) {
        if (err instanceof ClientError && err.status === 403 && err.code === 'CSRF_TOKEN_INVALID') {
          if (identityEpoch !== reqEpoch || principalId !== reqPrincipal) {
            throw new ClientError(409, 'IDENTITY_CHANGED', 'Account session changed; refusing to retry mutation.');
          }
          // Revalidate active principal BEFORE refreshing CSRF and retrying once.
          const sess = await getSession();
          if (identityEpoch !== reqEpoch || principalId !== reqPrincipal) {
            throw new ClientError(409, 'IDENTITY_CHANGED', 'Account session changed during verification.');
          }
          if (!sess.authenticated || !sess.user) {
            throw new ClientError(401, 'UNAUTHENTICATED', 'Session expired. Sign in again.');
          }
          if (sess.user.id !== reqPrincipal) {
            throw new ClientError(409, 'IDENTITY_CHANGED', 'Signed-in account changed; refusing cross-account replay.');
          }

          const freshToken = await ensureSessionCsrf(reqPrincipal, true);
          if (identityEpoch !== reqEpoch || principalId !== reqPrincipal) {
            throw new ClientError(409, 'IDENTITY_CHANGED', 'Account session changed before retry.');
          }
          const retryHeaders = Object.assign({}, extraHeaders || {}, {
            'X-Counterfactual-CSRF': freshToken
          });
          return rawFetchJson(method, apiPath, bodyObj, retryHeaders, fetchOpts);
        }
        throw err;
      }
    }

    function listWorkspaces(limit) {
      const q = typeof limit === 'number' && Number.isInteger(limit) ? '?limit=' + limit : '';
      return rawFetchJson('GET', '/api/v1/workspaces' + q);
    }

    function getWorkspace(id) {
      return rawFetchJson('GET', '/api/v1/workspaces/' + encodeURIComponent(String(id)));
    }

    function createWorkspace(payload) {
      return mutateAuthenticated('POST', '/api/v1/workspaces', payload);
    }

    function updateWorkspace(id, payload) {
      const headers = {};
      if (payload && Number.isInteger(payload.expectedRevision)) {
        headers['If-Match'] = '"rev-' + payload.expectedRevision + '"';
      }
      return mutateAuthenticated('PUT', '/api/v1/workspaces/' + encodeURIComponent(String(id)), payload, headers);
    }

    function getCopilotStatus() {
      return rawFetchJson('GET', '/api/v1/copilot/status');
    }

    function requestCopilotAssist(body, reqOpts) {
      return mutateAuthenticated('POST', '/api/v1/copilot/assist', body, null, reqOpts || null);
    }

    function clearCsrf() {
      csrfToken = null;
      csrfPrincipalId = null;
    }

    return {
      probeHealth,
      getSession,
      login,
      logout,
      setIdentity,
      clearIdentity,
      abortInFlight,
      getIdentityEpoch: () => identityEpoch,
      getPrincipalId: () => principalId,
      clearCsrf,
      listWorkspaces,
      getWorkspace,
      createWorkspace,
      updateWorkspace,
      getCopilotStatus,
      requestCopilotAssist
    };
  }

  function createSaveQueue(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const client = opts.client;
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : null;
    const onSaved = typeof opts.onSaved === 'function' ? opts.onSaved : null;
    const onAuthExpired = typeof opts.onAuthExpired === 'function' ? opts.onAuthExpired : null;

    let queueEpoch = 0;
    let boundIdentityEpoch = 0;
    let boundOwnerId = null;
    let workspaceId = null;
    let title = '';
    let revision = null;
    let state = 'idle'; // idle | saved | saving | conflict | error
    let inFlight = false;
    let pendingSnapshot = null;
    let lastFailedSnapshot = null;
    let conflict = null;
    let lastError = null;

    function isIdentityStillCurrent() {
      if (!boundOwnerId) return false;
      const curEpoch = typeof client.getIdentityEpoch === 'function' ? client.getIdentityEpoch() : boundIdentityEpoch;
      const curPrincipal = typeof client.getPrincipalId === 'function' ? client.getPrincipalId() : boundOwnerId;
      return curEpoch === boundIdentityEpoch && curPrincipal === boundOwnerId;
    }

    function isDirty() {
      return Boolean(inFlight || pendingSnapshot !== null || lastFailedSnapshot !== null || conflict !== null);
    }

    function getState() {
      return {
        workspaceId,
        ownerId: boundOwnerId,
        title,
        revision,
        state,
        inFlight,
        dirty: isDirty(),
        conflict: conflict ? Object.assign({}, conflict) : null,
        lastError: lastError ? { code: lastError.code, message: lastError.message, status: lastError.status } : null
      };
    }

    function notify() {
      if (onStatus) {
        onStatus(getState());
      }
    }

    function bindWorkspace(info) {
      queueEpoch += 1;
      workspaceId = info && info.id ? String(info.id) : null;
      boundOwnerId = info && info.ownerId
        ? String(info.ownerId)
        : (typeof client.getPrincipalId === 'function' ? client.getPrincipalId() : null);
      boundIdentityEpoch = typeof client.getIdentityEpoch === 'function' ? client.getIdentityEpoch() : 0;
      title = info && typeof info.title === 'string' ? info.title : '';
      revision = info && Number.isInteger(info.revision) ? info.revision : null;
      state = workspaceId ? 'saved' : 'idle';
      inFlight = false;
      pendingSnapshot = null;
      lastFailedSnapshot = null;
      conflict = null;
      lastError = null;
      notify();
    }

    function unbind() {
      queueEpoch += 1;
      workspaceId = null;
      boundOwnerId = null;
      boundIdentityEpoch = 0;
      title = '';
      revision = null;
      state = 'idle';
      inFlight = false;
      pendingSnapshot = null;
      lastFailedSnapshot = null;
      conflict = null;
      lastError = null;
      notify();
    }

    async function flush() {
      if (!workspaceId || inFlight || !pendingSnapshot || conflict) return false;
      if (!isIdentityStillCurrent()) {
        unbind();
        return false;
      }

      const myQueueEpoch = queueEpoch;
      const myIdentityEpoch = boundIdentityEpoch;
      const myOwnerId = boundOwnerId;
      const myWorkspaceId = workspaceId;
      const expectedRevision = revision;
      const snapshot = pendingSnapshot;
      pendingSnapshot = null;
      lastFailedSnapshot = null;
      lastError = null;
      inFlight = true;
      state = 'saving';
      notify();

      try {
        const res = await client.updateWorkspace(myWorkspaceId, {
          expectedRevision,
          title: snapshot.title,
          model: snapshot.model
        });

        const curEpoch = typeof client.getIdentityEpoch === 'function' ? client.getIdentityEpoch() : myIdentityEpoch;
        const curPrincipal = typeof client.getPrincipalId === 'function' ? client.getPrincipalId() : myOwnerId;
        if (
          queueEpoch !== myQueueEpoch ||
          workspaceId !== myWorkspaceId ||
          curEpoch !== myIdentityEpoch ||
          curPrincipal !== myOwnerId
        ) {
          // Stale reply from previous workspace or account; discard completely.
          return false;
        }

        // Strict 2xx validation: never fabricate expectedRevision + 1 on malformed responses!
        const ws = res && res.workspace && typeof res.workspace === 'object' ? res.workspace : null;
        if (
          !ws ||
          ws.id !== myWorkspaceId ||
          !Number.isInteger(ws.revision) ||
          ws.revision <= expectedRevision
        ) {
          throw new ClientError(0, 'INVALID_RESPONSE', 'Server returned an incomplete workspace save acknowledgment.');
        }

        inFlight = false;
        revision = ws.revision;
        if (typeof ws.title === 'string') {
          title = ws.title;
        }
        if (onSaved) {
          onSaved(ws, res.warnings || []);
        }

        if (pendingSnapshot) {
          return flush();
        }
        state = 'saved';
        notify();
        return true;
      } catch (err) {
        const curEpoch = typeof client.getIdentityEpoch === 'function' ? client.getIdentityEpoch() : myIdentityEpoch;
        const curPrincipal = typeof client.getPrincipalId === 'function' ? client.getPrincipalId() : myOwnerId;
        if (
          queueEpoch !== myQueueEpoch ||
          workspaceId !== myWorkspaceId ||
          curEpoch !== myIdentityEpoch ||
          curPrincipal !== myOwnerId
        ) {
          return false;
        }

        inFlight = false;
        const activeDraft = pendingSnapshot || snapshot;
        pendingSnapshot = null;

        if (err && (err.status === 401 || err.code === 'UNAUTHENTICATED' || err.code === 'IDENTITY_CHANGED')) {
          const expiredDraft = {
            ownerId: myOwnerId,
            workspaceId: myWorkspaceId,
            expectedRevision,
            model: cloneJson(activeDraft.model),
            title: activeDraft.title
          };
          unbind();
          if (onAuthExpired) {
            onAuthExpired(expiredDraft, err);
          }
          return false;
        }

        if (err && err.status === 409 && err.code === 'REVISION_CONFLICT') {
          conflict = {
            workspaceId: myWorkspaceId,
            ownerId: myOwnerId,
            expectedRevision,
            currentRevision: err.details && Number.isInteger(err.details.currentRevision)
              ? err.details.currentRevision
              : null,
            updatedAt: err.details && err.details.updatedAt ? err.details.updatedAt : null,
            graphDigest: err.details && err.details.graphDigest ? err.details.graphDigest : null,
            message: err.message || 'Workspace was updated elsewhere.',
            draftModel: cloneJson(activeDraft.model),
            draftTitle: activeDraft.title
          };
          lastError = err;
          state = 'conflict';
          notify();
          return false;
        }

        lastFailedSnapshot = activeDraft;
        lastError = err instanceof ClientError
          ? err
          : new ClientError(0, 'SAVE_FAILED', err && err.message ? err.message : 'Save failed.');
        state = 'error';
        notify();
        return false;
      }
    }

    function enqueue(snapshot) {
      if (!workspaceId || !snapshot || !snapshot.model || !isIdentityStillCurrent()) return;
      const cloned = {
        model: cloneJson(snapshot.model),
        title: typeof snapshot.title === 'string' && snapshot.title.trim() ? snapshot.title.trim() : title
      };
      if (conflict) {
        conflict = Object.assign({}, conflict, {
          draftModel: cloned.model,
          draftTitle: cloned.title
        });
        notify();
        return;
      }
      pendingSnapshot = cloned;
      lastFailedSnapshot = null;
      if (!inFlight) {
        void flush();
      } else {
        notify();
      }
    }

    async function retry() {
      if (!workspaceId || conflict || inFlight || !isIdentityStillCurrent()) return false;
      const toSend = pendingSnapshot || lastFailedSnapshot;
      if (!toSend) return false;
      pendingSnapshot = toSend;
      lastFailedSnapshot = null;
      return flush();
    }

    async function saveDraftAsNew(newTitle) {
      if (!isIdentityStillCurrent()) {
        throw new ClientError(401, 'UNAUTHENTICATED', 'Sign in again to save this draft.');
      }
      const myIdentityEpoch = boundIdentityEpoch;
      const myOwnerId = boundOwnerId;
      const draft = conflict
        ? { model: conflict.draftModel, title: conflict.draftTitle }
        : (pendingSnapshot || lastFailedSnapshot);
      if (!draft || !draft.model) {
        throw new ClientError(400, 'NO_DRAFT', 'No unsaved draft available to save.');
      }
      const chosenTitle = typeof newTitle === 'string' && newTitle.trim()
        ? newTitle.trim()
        : (draft.title || title || 'Untitled workspace') + ' (Copy)';
      const created = await client.createWorkspace({
        title: chosenTitle,
        model: cloneJson(draft.model)
      });
      const curEpoch = typeof client.getIdentityEpoch === 'function' ? client.getIdentityEpoch() : myIdentityEpoch;
      const curPrincipal = typeof client.getPrincipalId === 'function' ? client.getPrincipalId() : myOwnerId;
      if (curEpoch !== myIdentityEpoch || curPrincipal !== myOwnerId) {
        throw new ClientError(409, 'IDENTITY_CHANGED', 'Account changed while saving draft copy.');
      }
      if (
        !created ||
        !created.workspace ||
        typeof created.workspace.id !== 'string' ||
        !Number.isInteger(created.workspace.revision)
      ) {
        throw new ClientError(0, 'INVALID_RESPONSE', 'Malformed workspace creation response.');
      }
      bindWorkspace({
        id: created.workspace.id,
        ownerId: myOwnerId,
        title: created.workspace.title,
        revision: created.workspace.revision
      });
      return created;
    }

    function getDraft() {
      if (conflict) return { model: cloneJson(conflict.draftModel), title: conflict.draftTitle, ownerId: boundOwnerId };
      if (pendingSnapshot) return { model: cloneJson(pendingSnapshot.model), title: pendingSnapshot.title, ownerId: boundOwnerId };
      if (lastFailedSnapshot) return { model: cloneJson(lastFailedSnapshot.model), title: lastFailedSnapshot.title, ownerId: boundOwnerId };
      return null;
    }

    return {
      bindWorkspace,
      unbind,
      enqueue,
      retry,
      saveDraftAsNew,
      getDraft,
      isDirty,
      getState
    };
  }

  const api = {
    ClientError,
    getRuntimeMode,
    canProbeServer,
    createClient,
    createSaveQueue
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CausalWorkspaceClient = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
