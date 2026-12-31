/**
 * github-sync.js - save a browser project to the user's own GitHub.
 *
 * Zero dependencies, framework-free, ES module. Works from a plain static site:
 *
 *   import { createGitHubSync } from './github-sync.js';
 *   const gh = createGitHubSync();
 *   gh.auth.setToken(token);
 *   const me = await gh.auth.verify();
 *   await gh.sync.pushProject({ owner: me.login, name: 'my-ide-project', files, message: 'first commit' });
 *
 * Everything that talks to GitHub goes through `request()`, which maps HTTP
 * failures onto typed errors (bad token, rate limit, conflict, ...) and keeps
 * the rate-limit snapshot up to date.
 *
 * Read README.md for the API, the token scopes, and the one thing GitHub makes
 * impossible in a browser tab (device flow needs CORS that github.com does not send).
 */

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_OAUTH_BASE = 'https://github.com';
const DEFAULT_STORAGE_KEY = 'pyide.github';
const API_VERSION = '2022-11-28';
const UA = 'pyide-github-sync/1.0';

/* ------------------------------------------------------------------ errors */

/** Base class for everything this module throws. */
export class GitHubError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = info.name || 'GitHubError';
    this.code = info.code || 'github_error';
    this.status = info.status || 0;
    this.requestId = info.requestId || null;
    this.documentationUrl = info.documentationUrl || null;
    this.rateLimit = info.rateLimit || null;
    this.details = info.details === undefined ? null : info.details;
    this.hint = info.hint || null;
    if (info.cause) this.cause = info.cause;
  }
  toJSON() {
    return {
      name: this.name, code: this.code, message: this.message, status: this.status,
      hint: this.hint, requestId: this.requestId, rateLimit: this.rateLimit, details: this.details,
    };
  }
}

/** 401: the token is wrong, expired or revoked. */
export class GitHubAuthError extends GitHubError {
  constructor(message, info = {}) { super(message, { ...info, name: 'GitHubAuthError', code: 'auth' }); }
}

/** 403 without a rate limit: the token lacks a scope or permission. */
export class GitHubPermissionError extends GitHubError {
  constructor(message, info = {}) { super(message, { ...info, name: 'GitHubPermissionError', code: 'permission' }); }
}

/** 403/429 with x-ratelimit-remaining: 0, or a Retry-After. */
export class GitHubRateLimitError extends GitHubError {
  constructor(message, info = {}) {
    super(message, { ...info, name: 'GitHubRateLimitError', code: 'rate_limit' });
    this.resetAt = info.rateLimit && info.rateLimit.reset ? new Date(info.rateLimit.reset) : null;
    this.retryAfterMs = info.retryAfterMs || null;
  }
}

/** 404: wrong owner/name, or the token cannot see it. */
export class GitHubNotFoundError extends GitHubError {
  constructor(message, info = {}) { super(message, { ...info, name: 'GitHubNotFoundError', code: 'not_found' }); }
}

/**
 * The remote moved, or a ref update was refused as non-fast-forward.
 * Carries enough detail for the UI to show a real choice instead of a red toast.
 */
export class GitHubConflictError extends GitHubError {
  constructor(message, info = {}) {
    super(message, { ...info, name: 'GitHubConflictError', code: 'conflict' });
    this.baseSha = info.baseSha || null;
    this.remoteSha = info.remoteSha || null;
    this.changedPaths = info.changedPaths || [];
    this.localOnlyPaths = info.localOnlyPaths || [];
  }
}

/** 422: GitHub rejected the payload (bad ref name, empty commit, oversize blob...). */
export class GitHubValidationError extends GitHubError {
  constructor(message, info = {}) { super(message, { ...info, name: 'GitHubValidationError', code: 'validation' }); }
}

/** fetch() itself failed: offline, DNS, or a browser CORS block. */
export class GitHubNetworkError extends GitHubError {
  constructor(message, info = {}) { super(message, { ...info, name: 'GitHubNetworkError', code: info.code || 'network' }); }
}

/* --------------------------------------------------------------- utilities */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

export function toBytes(content) {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (ArrayBuffer.isView(content)) return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  return textEncoder.encode(String(content ?? ''));
}

export function toBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

export function fromBase64(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
  const raw = atob(clean);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** True when the bytes are not valid UTF-8, i.e. treat as binary. */
export function looksBinary(bytes) {
  try { strictDecoder.decode(bytes); return false; } catch { return true; }
}

function decodeText(bytes) {
  try { return strictDecoder.decode(bytes); } catch { return null; }
}

/* SHA-1, needed for git object ids. Browsers do not expose SHA-1 through
 * crypto.subtle, and we want it locally so we only upload blobs that changed. */
function sha1Bytes(bytes) {
  const ml = bytes.length;
  const withPad = (((ml + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(withPad);
  buf.set(bytes);
  buf[ml] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLenHi = Math.floor((ml * 8) / 0x100000000);
  const bitLenLo = (ml * 8) >>> 0;
  view.setUint32(withPad - 8, bitLenHi);
  view.setUint32(withPad - 4, bitLenLo);

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);
  for (let i = 0; i < withPad; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getInt32(i + j * 4);
    for (let j = 16; j < 80; j++) {
      const n = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
      w[j] = (n << 1) | (n >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (j < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  ov.setInt32(0, h0); ov.setInt32(4, h1); ov.setInt32(8, h2); ov.setInt32(12, h3); ov.setInt32(16, h4);
  let hex = '';
  for (const byte of out) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Git blob id: sha1("blob <len>\0" + bytes). Same value `git hash-object` gives. */
export function gitBlobSha(content) {
  const bytes = toBytes(content);
  const header = textEncoder.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header, 0);
  all.set(bytes, header.length);
  return sha1Bytes(all);
}

/* ------------------------------------------------------------ path helpers */

export function normalizePath(path) {
  const raw = String(path ?? '').replace(/\\/g, '/').trim();
  if (!raw) throw new GitHubValidationError('A file path is empty.');
  if (raw.startsWith('/')) throw new GitHubValidationError(`Path "${raw}" is absolute; use a path relative to the project root.`);
  const parts = raw.split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new GitHubValidationError(`Path "${raw}" walks out of the project with "..".`);
    if (part === '.git') throw new GitHubValidationError(`Path "${raw}" touches .git.`);
    if (/[\u0000-\u001f]/.test(part)) throw new GitHubValidationError(`Path "${raw}" contains control characters.`);
    out.push(part);
  }
  if (!out.length) throw new GitHubValidationError(`Path "${raw}" has no file name.`);
  return out.join('/');
}

/** Accepts an array of {path, content}, a Map, or a plain {path: content} object. */
export function normalizeFiles(input) {
  if (!input) return [];
  const list = [];
  const push = (path, content, extra = {}) => list.push({ path: normalizePath(path), content, ...extra });
  if (input instanceof Map) {
    for (const [path, content] of input) push(path, content);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') throw new GitHubValidationError('Each file must be { path, content }.');
      if (item.content === undefined || item.content === null) {
        throw new GitHubValidationError(`File "${item.path}" has no content. Use "" for an empty file.`);
      }
      push(item.path, item.content, item.executable ? { executable: true } : {});
    }
  } else if (typeof input === 'object') {
    for (const [path, content] of Object.entries(input)) push(path, content);
  } else {
    throw new GitHubValidationError('files must be an array, a Map, or an object keyed by path.');
  }
  const seen = new Set();
  for (const file of list) {
    if (seen.has(file.path)) throw new GitHubValidationError(`Duplicate file path "${file.path}".`);
    seen.add(file.path);
  }
  return list.sort((a, b) => a.path.localeCompare(b.path));
}

/** GitHub repo names: letters, digits, . - _ and no spaces. */
export function normalizeRepoName(name) {
  const cleaned = String(name ?? '').trim().toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 100);
  if (!cleaned) throw new GitHubValidationError('That name leaves nothing usable as a repository name.');
  return cleaned;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = new Array(Math.min(limit, items.length || 1)).fill(0).map(async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const timer = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(timer); reject(abortError()); }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function parseLinkNext(header) {
  if (!header) return null;
  for (const part of header.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="?next"?/);
    if (match) return match[1];
  }
  return null;
}

/* ----------------------------------------------------------------- storage */

/** localStorage when it exists and is writable, otherwise an in-memory stand-in. */
export function defaultStorage() {
  try {
    if (typeof localStorage !== 'undefined') {
      const probe = '__pyide_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return localStorage;
    }
  } catch { /* private mode, sandboxed iframe, file:// in some browsers */ }
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    get persistent() { return false; },
  };
}

function safeParse(raw, fallback = null) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

/* ----------------------------------------------------------- http plumbing */

/**
 * @param {object} cfg
 * @param {string} [cfg.token]                personal access token (fine-grained or classic)
 * @param {string} [cfg.clientId]             OAuth app client id, for device flow
 * @param {string} [cfg.oauthProxyUrl]        base URL of a CORS proxy for the OAuth endpoints (see README)
 * @param {string} [cfg.apiBase]              default https://api.github.com
 * @param {string} [cfg.oauthBase]            default https://github.com
 * @param {Storage} [cfg.storage]             getItem/setItem/removeItem; defaults to localStorage
 * @param {string} [cfg.storageKey]           default "pyide.github"
 * @param {Function} [cfg.fetch]              injectable fetch (tests, older runtimes)
 * @param {boolean} [cfg.persistToken]        default true: remember the token in storage
 * @param {number} [cfg.timeoutMs]            per-request timeout, default 30000
 * @param {Function} [cfg.logger]             { debug, warn } - never receives the token
 */
export function createGitHubSync(cfg = {}) {
  const apiBase = (cfg.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const oauthBase = (cfg.oauthBase || DEFAULT_OAUTH_BASE).replace(/\/+$/, '');
  const oauthProxyUrl = cfg.oauthProxyUrl ? String(cfg.oauthProxyUrl).replace(/\/+$/, '') : null;
  const storageKey = cfg.storageKey || DEFAULT_STORAGE_KEY;
  const storage = cfg.storage || defaultStorage();
  const fetchImpl = cfg.fetch || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  const timeoutMs = cfg.timeoutMs || 30000;
  const persistToken = cfg.persistToken !== false;
  const log = cfg.logger || { debug() {}, warn() {} };

  if (!fetchImpl) {
    throw new GitHubError('No fetch() in this environment. Pass options.fetch.', { code: 'no_fetch' });
  }

  const state = {
    token: null,
    tokenSource: null,      // 'pat' | 'oauth' | 'restored'
    tokenScopes: null,      // from x-oauth-scopes, null for fine-grained tokens
    refreshToken: null,
    accessTokenExpiresAt: null,
    rateLimit: null,
    deviceFlow: null,
  };

  /* ---- token persistence. The token never goes into logs or error messages. */
  function loadStored() {
    const saved = safeParse(storage.getItem(storageKey));
    if (!saved) return;
    if (saved.token) { state.token = saved.token; state.tokenSource = 'restored'; }
    if (saved.tokenScopes) state.tokenScopes = saved.tokenScopes;
    if (saved.refreshToken) state.refreshToken = saved.refreshToken;
    if (saved.accessTokenExpiresAt) state.accessTokenExpiresAt = saved.accessTokenExpiresAt;
  }

  function saveStored() {
    if (!persistToken) return;
    const payload = {
      token: state.token || null,
      tokenScopes: state.tokenScopes || null,
      refreshToken: state.refreshToken || null,
      accessTokenExpiresAt: state.accessTokenExpiresAt || null,
    };
    try { storage.setItem(storageKey, JSON.stringify(payload)); } catch { /* quota or blocked */ }
  }

  function setToken(token, opts = {}) {
    const clean = String(token || '').trim();
    if (!clean) throw new GitHubAuthError('That token is empty.', { hint: 'Paste the token GitHub showed you after creating it.' });
    state.token = clean;
    state.tokenSource = opts.source || 'pat';
    state.tokenScopes = opts.scopes || null;
    if (opts.refreshToken) state.refreshToken = opts.refreshToken;
    if (opts.expiresIn) state.accessTokenExpiresAt = Date.now() + opts.expiresIn * 1000;
    if (opts.persist === false || !persistToken) {
      try { storage.removeItem(storageKey); } catch { /* ignore */ }
    } else {
      saveStored();
    }
    return { token: clean, source: state.tokenSource };
  }

  function clearToken() {
    state.token = null; state.tokenSource = null; state.tokenScopes = null;
    state.refreshToken = null; state.accessTokenExpiresAt = null;
    try { storage.removeItem(storageKey); } catch { /* ignore */ }
  }

  function readRateLimit(res) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining === null) return state.rateLimit;
    const limit = Number(res.headers.get('x-ratelimit-limit') || 0);
    const reset = Number(res.headers.get('x-ratelimit-reset') || 0);
    state.rateLimit = {
      limit,
      remaining: Number(remaining),
      used: Number(res.headers.get('x-ratelimit-used') || limit - Number(remaining)),
      reset: reset * 1000,
      resource: res.headers.get('x-ratelimit-resource') || 'core',
    };
    return state.rateLimit;
  }

  /**
   * One GitHub API call. Everything else in this module goes through here.
   * @returns {Promise<any>} parsed JSON (null for 204), or the Response when `raw: true`
   */
  async function request(path, opts = {}) {
    const method = opts.method || 'GET';
    const url = /^https?:\/\//.test(path) ? path : apiBase + path;
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      ...(opts.headers || {}),
    };
    if (typeof window === 'undefined') headers['User-Agent'] = UA;
    const token = opts.token === null ? null : (opts.token || state.token);
    if (token && opts.auth !== false) headers.Authorization = `Bearer ${token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs || timeoutMs);
    const onOuterAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) { clearTimeout(timer); throw abortError(); }
      opts.signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let timedOut = false;
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal,
        credentials: 'omit',
        mode: 'cors',
        redirect: 'follow',
      });
    } catch (cause) {
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
      if (cause && cause.name === 'AbortError') {
        if (opts.signal && opts.signal.aborted) throw cause;
        throw new GitHubNetworkError(
          `GitHub did not answer within ${Math.round((opts.timeoutMs || timeoutMs) / 1000)}s.`,
          { code: 'timeout', hint: 'Try again. If it keeps happening, check the connection or a proxy in the way.' },
        );
      }
      const isBrowser = typeof window !== 'undefined';
      throw new GitHubNetworkError(
        isBrowser
          ? 'Could not reach GitHub from this page. Check the connection; if the browser blocked the request, it was a CORS or offline failure.'
          : 'Could not reach GitHub. Check the network.',
        {
          cause,
          hint: isBrowser
            ? 'api.github.com allows cross-origin calls, so this is usually offline, a blocked extension, or an ad-blocker.'
            : 'Check DNS and outbound HTTPS.',
        },
      );
    }
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);

    const rateLimit = readRateLimit(res);
    if (res.ok) {
      if (opts.raw) return res;
      if (res.status === 204) return null;
      const text = await res.text();
      if (!text) return null;
      try { return JSON.parse(text); } catch { return text; }
    }

    const text = await res.text();
    let body = null;
    if (text) { try { body = JSON.parse(text); } catch { body = text; } }

    const message = (body && body.message) || (typeof body === 'string' ? body : '') || `GitHub returned ${res.status}.`;
    const docs = body && body.documentation_url;
    const requestId = res.headers.get('x-github-request-id');
    const info = { status: res.status, details: body, documentationUrl: docs, requestId, rateLimit };
    const accepted = res.headers.get('x-accepted-oauth-scopes');
    const granted = res.headers.get('x-oauth-scopes');
    const retryAfter = Number(res.headers.get('retry-after') || 0);

    if (res.status === 401) {
      throw new GitHubAuthError(
        'GitHub rejected the token. It may be expired, revoked, or typed wrong.',
        { ...info, hint: 'Create a new token and paste it again. Tokens cannot be recovered once lost.' },
      );
    }

    if (res.status === 429 || (res.status === 403 && (retryAfter || (rateLimit && rateLimit.remaining === 0)))) {
      const resetAt = rateLimit && rateLimit.reset ? new Date(rateLimit.reset) : null;
      throw new GitHubRateLimitError(
        resetAt
          ? `GitHub's rate limit is used up. It resets at ${resetAt.toLocaleTimeString()}.`
          : 'GitHub is rate limiting this request. Try again in a moment.',
        { ...info, retryAfterMs: retryAfter ? retryAfter * 1000 : null },
      );
    }

    if (res.status === 403) {
      const scopeHint = accepted ? `This endpoint needs: ${accepted}.` : 'The token is missing a scope or permission for this action.';
      const grantedHint = granted ? ` This token has: ${granted || '(none reported)'}.` : '';
      throw new GitHubPermissionError(`${message} ${scopeHint}${grantedHint}`.trim(), {
        ...info,
        hint: 'Fine-grained tokens need Contents: read and write, plus Administration: write to create a repo, Pages: write to publish, and Workflows: write to push .github/workflows files.',
      });
    }

    if (res.status === 404) {
      throw new GitHubNotFoundError(
        `${message} The repo, branch or path may not exist, or the token cannot see it.`,
        { ...info, hint: 'Check the owner and repo name, and that the token is scoped to that repository.' },
      );
    }

    if (res.status === 409) {
      throw new GitHubConflictError(message, info);
    }

    if (res.status === 422) {
      throw new GitHubValidationError(message, info);
    }

    throw new GitHubError(message, info);
  }

  /* ------------------------------------------------------------------ auth */

  const auth = {
    setToken,
    clearToken,
    getToken: () => state.token,
    hasToken: () => Boolean(state.token),
    get tokenSource() { return state.tokenSource; },
    get scopes() { return state.tokenScopes; },
    get expiresAt() { return state.accessTokenExpiresAt ? new Date(state.accessTokenExpiresAt) : null; },

    /** GET /user, plus a read of the scope headers. Tells the UI who is connected. */
    async verify(opts = {}) {
      const res = await request('/user', { raw: true, ...opts });
      const scopesHeader = res.headers.get('x-oauth-scopes');
      state.tokenScopes = scopesHeader === null ? null : scopesHeader.split(',').map((s) => s.trim()).filter(Boolean);
      const user = await res.json();
      const isFineGrained = state.tokenScopes === null;
      const warnings = [];
      if (!isFineGrained) {
        const has = (s) => state.tokenScopes.includes(s);
        if (!has('repo') && !has('public_repo')) warnings.push('This classic token has no repo scope, so it cannot push.');
        if (!has('workflow')) warnings.push('No workflow scope: pushing .github/workflows files will be refused.');
      }
      saveStored();
      return {
        login: user.login,
        id: user.id,
        name: user.name || null,
        avatarUrl: user.avatar_url || null,
        htmlUrl: user.html_url,
        scopes: state.tokenScopes,
        isFineGrained,
        warnings,
        rateLimit: state.rateLimit,
      };
    },

    /**
     * Device flow step 1. Returns the code to show the user.
     * Needs a client id, and in a browser tab it needs oauthProxyUrl (see README).
     */
    async startDeviceFlow(opts = {}) {
      const clientId = opts.clientId || cfg.clientId;
      if (!clientId) {
        throw new GitHubError('Device flow needs an OAuth app client id.', {
          code: 'no_client_id',
          hint: 'Pass clientId when creating the module, or use a personal access token instead.',
        });
      }
      if (typeof window !== 'undefined' && !oauthProxyUrl && !opts.allowDirect) {
        throw new GitHubNetworkError(
          'github.com does not send CORS headers, so a browser tab cannot start device flow directly.',
          {
            code: 'cors_blocked',
            hint: 'Use the personal access token path, or set oauthProxyUrl to a tiny proxy you host (see proxy/ in this folder).',
          },
        );
      }
      const base = oauthProxyUrl || oauthBase;
      const body = await request(`${base}/login/device/code`, {
        method: 'POST', auth: false, token: null,
        body: { client_id: clientId, scope: opts.scope || 'repo' },
      });
      if (!body || !body.device_code) {
        throw new GitHubError('GitHub did not return a device code.', { code: 'device_flow', details: body });
      }
      state.deviceFlow = {
        deviceCode: body.device_code,
        userCode: body.user_code,
        verificationUri: body.verification_uri,
        verificationUriComplete: body.verification_uri_complete || null,
        interval: Math.max(5, Number(body.interval) || 5),
        expiresAt: Date.now() + (Number(body.expires_in) || 900) * 1000,
        clientId,
        scope: opts.scope || 'repo',
      };
      return { ...state.deviceFlow };
    },

    /** Device flow step 2: poll until the user approves, then keep the token. */
    async waitForDeviceToken(opts = {}) {
      const flow = state.deviceFlow;
      if (!flow) throw new GitHubError('Call startDeviceFlow() first.', { code: 'device_flow' });
      const base = oauthProxyUrl || oauthBase;
      let interval = flow.interval;
      for (;;) {
        if (Date.now() > flow.expiresAt) {
          throw new GitHubAuthError('That code expired. Start again for a fresh one.', { code: 'expired_token' });
        }
        await sleep(interval * 1000, opts.signal);
        if (opts.signal && opts.signal.aborted) throw abortError();
        let body;
        try {
          body = await request(`${base}/login/oauth/access_token`, {
            method: 'POST', auth: false, token: null,
            body: {
              client_id: flow.clientId,
              device_code: flow.deviceCode,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            },
          });
        } catch (err) {
          if (err instanceof GitHubNetworkError) throw err;
          throw err;
        }
        const error = body && body.error;
        if (!error && body && body.access_token) {
          setToken(body.access_token, {
            source: 'oauth',
            scopes: body.scope ? String(body.scope).split(',').map((s) => s.trim()).filter(Boolean) : null,
            refreshToken: body.refresh_token,
            expiresIn: body.expires_in,
          });
          state.deviceFlow = null;
          return { token: body.access_token, scope: body.scope || null, expiresIn: body.expires_in || null };
        }
        if (error === 'authorization_pending') { if (opts.onPending) opts.onPending({ flow }); continue; }
        if (error === 'slow_down') { interval += 5; continue; }
        if (error === 'expired_token') {
          throw new GitHubAuthError('That code expired. Start again for a fresh one.', { code: 'expired_token', details: body });
        }
        if (error === 'access_denied') {
          throw new GitHubAuthError('You cancelled the GitHub authorization.', { code: 'access_denied', details: body });
        }
        if (error === 'device_flow_disabled') {
          throw new GitHubAuthError('Device flow is not enabled for this OAuth app.', {
            code: 'device_flow_disabled',
            hint: 'In the OAuth app settings, tick "Enable Device Flow".',
          });
        }
        if (error === 'incorrect_client_credentials') {
          throw new GitHubAuthError('GitHub does not recognise this client id.', { code: 'bad_client', details: body });
        }
        throw new GitHubAuthError(body && body.error_description ? body.error_description : `Device flow failed: ${error || 'unknown error'}`, {
          code: error || 'device_flow', details: body,
        });
      }
    },

    /** Refresh an expiring OAuth token (GitHub issues these by default for apps created from 5 Jan 2027). */
    async refresh() {
      const clientId = cfg.clientId;
      const refreshToken = state.refreshToken;
      if (!refreshToken) throw new GitHubAuthError('No refresh token stored.', { code: 'no_refresh_token' });
      if (!clientId) throw new GitHubAuthError('Refreshing needs the OAuth app client id.', { code: 'no_client_id' });
      const base = oauthProxyUrl || oauthBase;
      const body = await request(`${base}/login/oauth/access_token`, {
        method: 'POST', auth: false, token: null,
        body: { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken },
      });
      if (!body || !body.access_token) {
        throw new GitHubAuthError('Could not refresh the GitHub token. Sign in again.', { code: 'refresh_failed', details: body });
      }
      setToken(body.access_token, {
        source: 'oauth',
        refreshToken: body.refresh_token || refreshToken,
        expiresIn: body.expires_in,
        scopes: body.scope ? String(body.scope).split(',').map((s) => s.trim()).filter(Boolean) : state.tokenScopes,
      });
      return { token: body.access_token, expiresIn: body.expires_in || null };
    },

    /** True when this environment can run device flow without a proxy. */
    deviceFlowAvailable: () => Boolean(cfg.clientId) && (typeof window === 'undefined' || Boolean(oauthProxyUrl)),
  };

  /* ----------------------------------------------------------------- repos */

  function mapRepo(repo) {
    return {
      id: repo.id,
      name: repo.name,
      fullName: repo.full_name,
      owner: repo.owner && repo.owner.login,
      private: Boolean(repo.private),
      description: repo.description || '',
      defaultBranch: repo.default_branch || 'main',
      htmlUrl: repo.html_url,
      cloneUrl: repo.clone_url,
      sizeKb: repo.size,
      pushedAt: repo.pushed_at,
      updatedAt: repo.updated_at,
      hasPages: Boolean(repo.has_pages),
      permissions: repo.permissions || null,
      archived: Boolean(repo.archived),
    };
  }

  const repos = {
    /** Repos the token can see, newest push first. Paginated; `pages` caps the walk. */
    async list(opts = {}) {
      const perPage = Math.min(100, opts.perPage || 100);
      const pages = Math.max(1, opts.pages || 2);
      const params = new URLSearchParams({
        affiliation: opts.affiliation || 'owner,collaborator',
        sort: opts.sort || 'pushed',
        direction: 'desc',
        per_page: String(perPage),
      });
      const out = [];
      let url = `/user/repos?${params}`;
      for (let page = 0; page < pages && url; page++) {
        const res = await request(url, { raw: true, signal: opts.signal });
        const batch = await res.json();
        if (!Array.isArray(batch)) break;
        for (const repo of batch) {
          if (opts.query) {
            const needle = opts.query.toLowerCase();
            const hay = `${repo.full_name} ${repo.description || ''}`.toLowerCase();
            if (!hay.includes(needle)) continue;
          }
          out.push(mapRepo(repo));
        }
        const next = parseLinkNext(res.headers.get('link'));
        url = next ? next.replace(apiBase, '') : null;
      }
      return out;
    },

    async get(owner, name, opts = {}) {
      const repo = await request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, opts);
      return mapRepo(repo);
    },

    /** null when the repo does not exist (or the token cannot see it). */
    async exists(owner, name, opts = {}) {
      try {
        return await repos.get(owner, name, opts);
      } catch (err) {
        if (err instanceof GitHubNotFoundError) return null;
        throw err;
      }
    },

    /** POST /user/repos. With a classic token this needs `repo`; fine-grained needs Administration: write. */
    async create(opts = {}) {
      const name = normalizeRepoName(opts.name);
      const body = {
        name,
        private: Boolean(opts.private),
        description: opts.description || '',
        homepage: opts.homepage || '',
        auto_init: Boolean(opts.autoInit),
        has_issues: opts.hasIssues !== false,
        has_wiki: false,
        has_projects: false,
      };
      if (opts.gitignoreTemplate) body.gitignore_template = opts.gitignoreTemplate;
      if (opts.licenseTemplate) body.license_template = opts.licenseTemplate;
      const repo = await request('/user/repos', { method: 'POST', body, signal: opts.signal });
      return mapRepo(repo);
    },

    /** Create the repo if missing. Returns { repo, created }. */
    async ensure(owner, name, opts = {}) {
      const existing = await repos.exists(owner, name, opts);
      if (existing) return { repo: existing, created: false };
      if (opts.create === false) {
        throw new GitHubNotFoundError(`No repository called ${owner}/${name}.`, { code: 'not_found' });
      }
      const repo = await repos.create({
        name,
        private: opts.private !== false,
        description: opts.description,
        autoInit: false,
        signal: opts.signal,
      });
      return { repo, created: true };
    },

    /** Turn on GitHub Pages for a branch. Idempotent: updates the source when Pages is already on. */
    async enablePages(owner, name, opts = {}) {
      const branch = opts.branch || 'main';
      const path = opts.path || '/';
      const body = { source: { branch, path } };
      try {
        const pages = await request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pages`, {
          method: 'POST', body, signal: opts.signal,
        });
        return normalizePages(pages, owner, name);
      } catch (err) {
        if (err instanceof GitHubConflictError || (err instanceof GitHubValidationError && /already enabled/i.test(err.message))) {
          const pages = await request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pages`, {
            method: 'PUT', body, signal: opts.signal,
          });
          return normalizePages(pages, owner, name);
        }
        if (err instanceof GitHubPermissionError) {
          err.hint = `${err.hint || ''} Enabling Pages needs Pages: write (fine-grained) or repo (classic), and private repos need a paid plan.`.trim();
        }
        throw err;
      }
    },

    async pagesInfo(owner, name, opts = {}) {
      try {
        const pages = await request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pages`, opts);
        return normalizePages(pages, owner, name);
      } catch (err) {
        if (err instanceof GitHubNotFoundError) return null;
        throw err;
      }
    },

    /** Every link worth showing the user after a push. */
    shareLinks(owner, name, opts = {}) {
      const repoUrl = `https://github.com/${owner}/${name}`;
      const pagesUrl = opts.pagesUrl || `https://${String(owner).toLowerCase()}.github.io/${name}/`;
      return {
        repoUrl,
        pagesUrl: opts.hasPages === false ? null : pagesUrl,
        cloneUrl: `${repoUrl}.git`,
        ideUrl: opts.ideBaseUrl ? `${String(opts.ideBaseUrl).replace(/[?#].*$/, '')}?repo=${owner}/${name}` : null,
      };
    },
  };

  function normalizePages(pages, owner, name) {
    if (!pages) return null;
    return {
      url: pages.html_url || `https://${String(owner).toLowerCase()}.github.io/${name}/`,
      status: pages.status || null,
      branch: pages.source && pages.source.branch,
      path: pages.source && pages.source.path,
      buildType: pages.build_type || null,
      cname: pages.cname || null,
      protectedDomainState: pages.protected_domain_state || null,
    };
  }

  /* ------------------------------------------------------------ git plumbing */

  function repoPath(owner, name) {
    if (!owner || !name) {
      throw new GitHubValidationError('Both an owner and a repository name are needed.', { hint: 'Use the login from auth.verify().' });
    }
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  }

  /** Current commit sha of a branch, or null for a brand new/empty repo. */
  async function headRef(owner, name, branch, opts = {}) {
    try {
      const ref = await request(`${repoPath(owner, name)}/git/ref/heads/${encodeURIComponent(branch)}`, opts);
      return ref && ref.object ? ref.object.sha : null;
    } catch (err) {
      if (err instanceof GitHubNotFoundError) return null;
      if (err instanceof GitHubConflictError && /empty/i.test(err.message)) return null;
      if (err instanceof GitHubValidationError && /empty/i.test(err.message)) return null;
      throw err;
    }
  }

  async function getCommit(owner, name, sha, opts = {}) {
    const commit = await request(`${repoPath(owner, name)}/git/commits/${sha}`, opts);
    return {
      sha: commit.sha,
      treeSha: commit.tree && commit.tree.sha,
      message: commit.message,
      author: commit.author ? { name: commit.author.name, email: commit.author.email, date: commit.author.date } : null,
      htmlUrl: commit.html_url || `https://github.com/${owner}/${name}/commit/${commit.sha}`,
    };
  }

  /** Blob entries for a whole tree. Walks subtrees when GitHub truncates the recursive listing. */
  async function collectTree(owner, name, treeSha, opts = {}) {
    const first = await request(`${repoPath(owner, name)}/git/trees/${treeSha}?recursive=1`, opts);
    const out = [];
    const push = (entry, prefix) => out.push({
      path: prefix ? `${prefix}/${entry.path}` : entry.path,
      mode: entry.mode,
      type: entry.type,
      sha: entry.sha,
      size: entry.size,
    });
    if (!first.truncated) {
      for (const entry of first.tree || []) push(entry, '');
      return { entries: out, truncated: false };
    }
    // Truncated (over 100k entries or 7 MB of tree): walk it directory by directory.
    const queue = [{ sha: treeSha, prefix: '' }];
    while (queue.length) {
      const { sha, prefix } = queue.shift();
      const tree = await request(`${repoPath(owner, name)}/git/trees/${sha}`, opts);
      for (const entry of tree.tree || []) {
        push(entry, prefix);
        if (entry.type === 'tree') queue.push({ sha: entry.sha, prefix: prefix ? `${prefix}/${entry.path}` : entry.path });
      }
    }
    return { entries: out, truncated: true };
  }

  const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

  /**
   * GitHub refuses every Git Data write (blobs, trees, commits, refs) with 409
   * "Git Repository is empty." until a repository has its first commit. So a push
   * to a freshly created repo has to seed that commit through the contents API,
   * which does not need the object database to exist yet. One file is enough to
   * create the branch; the rest of the project follows in the normal push.
   *
   * Returns { sha, branch, path } or null when there is nothing to seed.
   */
  async function bootstrapEmptyRepo(owner, name, branch, files, message, opts = {}) {
    if (!files.length) return null;
    const readme = files.find((file) => file.path.toLowerCase() === 'readme.md');
    const smallest = [...files].sort((a, b) => a.size - b.size)[0];
    // Never seed a workflow file: a token without workflow scope could not create it.
    const plain = files.filter((file) => !file.path.startsWith('.github/workflows/')).sort((a, b) => a.size - b.size)[0];
    const seed = readme || plain || smallest;
    const body = { message, content: toBase64(seed.bytes) };

    const put = (extra) => request(`${repoPath(owner, name)}/contents/${encodePath(seed.path)}`, {
      method: 'PUT', body: { ...body, ...extra }, signal: opts.signal,
    });

    let res;
    let usedFallback = false;
    try {
      res = await put({ branch });
    } catch (err) {
      // A repo whose default branch is not the one asked for: let GitHub pick it, then adopt it.
      if (!(err instanceof GitHubValidationError || err instanceof GitHubNotFoundError)) throw err;
      log.warn('[github-sync] bootstrap on the requested branch failed; using the default branch', { status: err.status });
      res = await put({});
      usedFallback = true;
    }
    const sha = res && res.commit && res.commit.sha;
    if (!sha) throw new GitHubError('GitHub did not return a commit for the first file.', { code: 'bootstrap_failed', details: res });

    let effectiveBranch = branch;
    if (usedFallback) {
      try {
        const repo = await request(repoPath(owner, name), { signal: opts.signal });
        if (repo && repo.default_branch) effectiveBranch = repo.default_branch;
      } catch { /* keep the requested branch */ }
    }
    log.debug('[github-sync] seeded the first commit', { path: seed.path, sha, branch: effectiveBranch });
    return { sha, branch: effectiveBranch, path: seed.path };
  }

  async function createBlob(owner, name, file, opts = {}) {
    const binary = file.binary === true || (file.binary !== false && looksBinary(file.bytes));
    const body = binary
      ? { content: toBase64(file.bytes), encoding: 'base64' }
      : { content: decodeText(file.bytes) ?? toBase64(file.bytes), encoding: 'utf-8' };
    const blob = await request(`${repoPath(owner, name)}/git/blobs`, { method: 'POST', body, signal: opts.signal });
    return blob.sha;
  }

  /* ------------------------------------------------------------------- sync */

  /**
   * Read a project out of GitHub.
   * @param {object} opts owner, name, branch, knownShas, pathPrefix, maxFileBytes, includeUnchanged
   */
  async function pullProject(opts = {}) {
    const { owner, name } = opts;
    const branch = opts.branch || 'main';
    const headSha = await headRef(owner, name, branch, { signal: opts.signal });
    if (!headSha) {
      return {
        owner, name, branch, commitSha: null, commit: null,
        files: [], unchangedPaths: [], deletedPaths: [], skipped: [], truncated: false, rateLimit: state.rateLimit,
      };
    }
    const commit = await getCommit(owner, name, headSha, { signal: opts.signal });
    const { entries, truncated } = await collectTree(owner, name, commit.treeSha, { signal: opts.signal });

    const prefix = opts.pathPrefix ? normalizePath(opts.pathPrefix).replace(/\/?$/, '/') : '';
    const known = opts.knownShas || {};
    const maxBytes = opts.maxFileBytes === undefined ? 2_000_000 : opts.maxFileBytes;
    const blobs = entries.filter((e) => e.type === 'blob' && (!prefix || e.path.startsWith(prefix)));

    const files = [];
    const unchangedPaths = [];
    const skipped = [];
    const toFetch = [];
    for (const entry of blobs) {
      const sha = known[entry.path];
      if (sha === entry.sha && !opts.includeUnchanged) { unchangedPaths.push(entry.path); continue; }
      if (maxBytes && entry.size > maxBytes && !opts.includeOversize) {
        skipped.push({ path: entry.path, sha: entry.sha, size: entry.size, reason: 'oversize' });
        continue;
      }
      toFetch.push(entry);
    }

    const concurrency = opts.concurrency || 6;
    const fetched = await mapLimit(toFetch, concurrency, async (entry) => {
      const blob = await request(`${repoPath(owner, name)}/git/blobs/${entry.sha}`, { signal: opts.signal });
      const bytes = fromBase64(blob.content);
      const text = decodeText(bytes);
      return {
        path: entry.path,
        sha: entry.sha,
        size: bytes.length,
        mode: entry.mode,
        binary: text === null,
        text,
        bytes,
      };
    });
    files.push(...fetched);

    const remotePaths = new Set(blobs.map((b) => b.path));
    const deletedPaths = Object.keys(known).filter((path) => !remotePaths.has(path) && (!prefix || path.startsWith(prefix)));

    if (opts.recordState !== false && opts.owner) {
      syncState.set(owner, name, branch, { commitSha: headSha, syncedAt: new Date().toISOString() });
    }

    return {
      owner, name, branch,
      commitSha: headSha,
      commit: { message: commit.message, author: commit.author, htmlUrl: commit.htmlUrl },
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
      unchangedPaths,
      deletedPaths,
      skipped,
      truncated,
      rateLimit: state.rateLimit,
    };
  }

  /**
   * Write a project to GitHub as one commit.
   * Never overwrites a moved remote unless you say so: pass onConflict: 'overwrite' or force: true.
   */
  async function pushProject(opts = {}) {
    const { owner, name } = opts;
    let branch = opts.branch || 'main';
    const message = (opts.message || 'Update from the browser IDE').trim();
    const files = normalizeFiles(opts.files);
    if (!files.length && !opts.deleteMissing) {
      throw new GitHubValidationError('There is nothing to push: the project has no files.');
    }

    const prepared = files.map((file) => {
      const bytes = toBytes(file.content);
      return { ...file, bytes, size: bytes.length, sha: gitBlobSha(bytes) };
    });
    const maxBlob = opts.maxBlobBytes || 40_000_000;
    const tooBig = prepared.filter((f) => f.size > maxBlob);
    if (tooBig.length) {
      throw new GitHubValidationError(
        `These files are over the ${Math.round(maxBlob / 1e6)} MB single-file limit: ${tooBig.map((f) => f.path).join(', ')}.`,
        { hint: 'GitHub refuses blobs over 100 MB outright; the API is practical below about 40 MB. Keep big data out of the repo.' },
      );
    }

    let headSha = await headRef(owner, name, branch, { signal: opts.signal });

    /* An empty repo has no object database yet: seed one commit first. */
    let bootstrapped = null;
    if (!headSha && prepared.length) {
      bootstrapped = await bootstrapEmptyRepo(owner, name, branch, prepared, message, opts);
      if (bootstrapped) {
        headSha = bootstrapped.sha;
        branch = bootstrapped.branch || branch;
      }
    }

    /* Conflict check before anything is uploaded. */
    let force = opts.force === true || opts.onConflict === 'overwrite';
    if (opts.baseSha && headSha && opts.baseSha !== headSha) {
      const [baseCommit, headCommit] = await Promise.all([
        getCommit(owner, name, opts.baseSha, { signal: opts.signal }).catch(() => null),
        getCommit(owner, name, headSha, { signal: opts.signal }),
      ]);
      let changedPaths = [];
      if (baseCommit && baseCommit.treeSha) {
        const [baseTree, headTree] = await Promise.all([
          collectTree(owner, name, baseCommit.treeSha, { signal: opts.signal }),
          collectTree(owner, name, headCommit.treeSha, { signal: opts.signal }),
        ]);
        changedPaths = diffTrees(baseTree.entries, headTree.entries);
      }
      if (!force) {
        throw new GitHubConflictError(
          `GitHub has moved since this project last synced (remote is now ${headSha.slice(0, 7)}). Nothing was uploaded.`,
          {
            baseSha: opts.baseSha,
            remoteSha: headSha,
            changedPaths,
            hint: 'Pull the remote version and merge, or push again with onConflict: "overwrite" to replace it.',
          },
        );
      }
      log.warn('[github-sync] overwriting a remote that moved', { baseSha: opts.baseSha, remoteSha: headSha });
    }

    const headCommit = headSha ? await getCommit(owner, name, headSha, { signal: opts.signal }) : null;
    let remoteByPath = new Map();
    if (headCommit) {
      const { entries } = await collectTree(owner, name, headCommit.treeSha, { signal: opts.signal });
      for (const entry of entries) if (entry.type === 'blob') remoteByPath.set(entry.path, entry);
    }

    const created = [];
    const updated = [];
    const unchanged = [];
    const seededPath = bootstrapped ? bootstrapped.path : null;
    for (const file of prepared) {
      const remote = remoteByPath.get(file.path);
      if (file.path === seededPath) created.push(file);
      else if (!remote) created.push(file);
      else if (remote.sha === file.sha) unchanged.push(file.path);
      else updated.push(file);
    }
    const deleted = [];
    if (opts.deleteMissing) {
      const localPaths = new Set(prepared.map((f) => f.path));
      for (const path of remoteByPath.keys()) if (!localPaths.has(path)) deleted.push(path);
    }

    const realChanges = created.filter((file) => file.path !== seededPath).length + updated.length + deleted.length;
    if (!realChanges) {
      return {
        owner, name, branch, commitSha: headSha, noop: true,
        created: bootstrapped ? [bootstrapped.path] : [], updated: [], deleted: [], unchanged,
        files: prepared.length, htmlUrl: `https://github.com/${owner}/${name}`,
        bootstrap: bootstrapped ? { sha: bootstrapped.sha, path: bootstrapped.path } : null,
        message: bootstrapped
          ? 'The repository was empty, so its first commit holds the seeded file and nothing else was needed.'
          : 'Nothing changed; no commit was created.',
        rateLimit: state.rateLimit,
      };
    }

    /* Upload only the blobs whose content actually changed. */
    const concurrency = opts.concurrency || 5;
    const toUpload = [...created, ...updated];
    const shas = await mapLimit(toUpload, concurrency, (file) => createBlob(owner, name, file, { signal: opts.signal }));
    const treeEntries = toUpload.map((file, i) => ({
      path: file.path,
      mode: file.executable ? '100755' : '100644',
      type: 'blob',
      sha: shas[i],
    }));
    for (const path of deleted) {
      const remote = remoteByPath.get(path);
      treeEntries.push({ path, mode: remote ? remote.mode : '100644', type: 'blob', sha: null });
    }

    const push = async (entries) => {
      const treeBody = { tree: entries };
      if (headCommit) treeBody.base_tree = headCommit.treeSha;
      const tree = await request(`${repoPath(owner, name)}/git/trees`, {
        method: 'POST', body: treeBody, signal: opts.signal,
      });
      const commitBody = {
        message,
        tree: tree.sha,
        parents: headSha ? [headSha] : [],
      };
      if (opts.author && opts.author.name && opts.author.email) {
        commitBody.author = {
          name: opts.author.name,
          email: opts.author.email,
          date: opts.author.date || new Date().toISOString(),
        };
      }
      const commit = await request(`${repoPath(owner, name)}/git/commits`, {
        method: 'POST', body: commitBody, signal: opts.signal,
      });
      if (headSha) {
        await request(`${repoPath(owner, name)}/git/refs/heads/${encodeURIComponent(branch)}`, {
          method: 'PATCH',
          body: { sha: commit.sha, force },
          signal: opts.signal,
        });
      } else {
        await request(`${repoPath(owner, name)}/git/refs`, {
          method: 'POST',
          body: { ref: `refs/heads/${branch}`, sha: commit.sha },
          signal: opts.signal,
        });
      }
      return commit;
    };

    let commit;
    try {
      commit = await push(treeEntries);
    } catch (err) {
      const workflowBlocked = err instanceof GitHubPermissionError && /workflow/i.test(err.message);
      if (workflowBlocked && opts.onWorkflowError === 'skip') {
        const droppedPaths = treeEntries.filter((entry) => entry.path.startsWith('.github/workflows/')).map((entry) => entry.path);
        const withoutWorkflows = treeEntries.filter((entry) => !entry.path.startsWith('.github/workflows/'));
        if (!withoutWorkflows.length) {
          // The only thing to push was a workflow file: do not leave an empty commit behind.
          return {
            owner, name, branch, commitSha: headSha, noop: true,
            created: [], updated: [], deleted: [], unchanged,
            files: prepared.length, htmlUrl: `https://github.com/${owner}/${name}`,
            bootstrap: bootstrapped ? { sha: bootstrapped.sha, path: bootstrapped.path } : null,
            message: `${droppedPaths.length} workflow file(s) were left out for lack of scope; nothing else changed.`,
            droppedWorkflows: droppedPaths.length,
            rateLimit: state.rateLimit,
          };
        }
        log.warn('[github-sync] retrying without .github/workflows files');
        commit = await push(withoutWorkflows);
        return finalize(commit, { droppedWorkflows: droppedPaths.length, droppedPaths });
      }
      if (workflowBlocked) {
        err.hint = 'Pushing .github/workflows files needs the workflow scope (classic token) or Workflows: write (fine-grained). '
          + 'Add the scope, or push with onWorkflowError: "skip" to leave those files out.';
      }
      if (err instanceof GitHubConflictError && /empty/i.test(err.message) && !opts._afterBootstrap && prepared.length) {
        log.warn('[github-sync] git data refused on an empty repo; seeding a first commit and retrying once');
        await bootstrapEmptyRepo(owner, name, branch, prepared, message, opts).catch(() => null);
        return pushProject({ ...opts, _afterBootstrap: true });
      }
      if (err instanceof GitHubValidationError && /fast forward|non-fast-forward/i.test(err.message)) {
        throw new GitHubConflictError(
          'GitHub refused the update because the branch moved. Nothing was replaced.',
          {
            remoteSha: (await headRef(owner, name, branch, { signal: opts.signal }).catch(() => null)),
            baseSha: opts.baseSha || headSha,
            hint: 'Pull the latest version, then push again with onConflict: "overwrite" if the local copy should win.',
          },
        );
      }
      throw err;
    }

    return finalize(commit, {});

    function finalize(commitResult, extra) {
      if (opts.recordState !== false) {
        syncState.set(owner, name, branch, { commitSha: commitResult.sha, syncedAt: new Date().toISOString() });
      }
      const droppedPaths = (extra && extra.droppedPaths) || [];
      const kept = (list) => list.filter((path) => !droppedPaths.includes(path));
      return {
        owner, name, branch,
        commitSha: commitResult.sha,
        bootstrap: bootstrapped ? { sha: bootstrapped.sha, path: bootstrapped.path } : null,
        noop: false,
        created: kept(created.map((f) => f.path)),
        updated: kept(updated.map((f) => f.path)),
        deleted,
        unchanged,
        files: prepared.length,
        htmlUrl: `https://github.com/${owner}/${name}/commit/${commitResult.sha}`,
        message: extra && extra.droppedWorkflows
          ? `Pushed, but ${extra.droppedWorkflows} workflow file(s) were left out for lack of scope.`
          : 'Pushed to GitHub.',
        droppedWorkflows: extra && extra.droppedWorkflows ? extra.droppedWorkflows : 0,
        rateLimit: state.rateLimit,
      };
    }
  }

  function diffTrees(baseEntries, headEntries) {
    const base = new Map(baseEntries.map((e) => [e.path, e.sha]));
    const head = new Map(headEntries.map((e) => [e.path, e.sha]));
    const changed = [];
    for (const [path, sha] of head) if (base.get(path) !== sha) changed.push(path);
    for (const path of base.keys()) if (!head.has(path)) changed.push(path);
    return changed.sort();
  }

  /* ------------------------------------------------------------ sync state */

  const STATE_KEY = `${storageKey}.state`;

  function readStateMap() {
    return safeParse(storage.getItem(STATE_KEY), {}) || {};
  }

  const syncState = {
    get(owner, name, branch = 'main') {
      const map = readStateMap();
      return map[`${owner}/${name}#${branch}`] || null;
    },
    set(owner, name, branch = 'main', value) {
      const map = readStateMap();
      map[`${owner}/${name}#${branch}`] = { ...value, owner, name, branch };
      try { storage.setItem(STATE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
    },
    clear(owner, name, branch = 'main') {
      const map = readStateMap();
      delete map[`${owner}/${name}#${branch}`];
      try { storage.setItem(STATE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
    },
    all() { return readStateMap(); },
  };

  /* -------------------------------------------------------------- one call */

  /**
   * Create the repo if needed, push, optionally publish Pages, return the links.
   * @returns {Promise<{repo, push, pages, links, created}>}
   */
  async function publish(opts = {}) {
    const me = opts.owner ? { login: opts.owner } : await auth.verify();
    const owner = me.login;
    const name = normalizeRepoName(opts.name);
    const branch = opts.branch || 'main';

    const { repo, created } = await repos.ensure(owner, name, {
      private: opts.private !== false,
      description: opts.description,
      create: opts.createRepo !== false,
      signal: opts.signal,
    });

    const push = await pushProject({
      owner, name, branch,
      files: opts.files,
      message: opts.message,
      baseSha: opts.baseSha,
      onConflict: opts.onConflict,
      deleteMissing: opts.deleteMissing,
      onWorkflowError: opts.onWorkflowError,
      author: opts.author,
      signal: opts.signal,
      recordState: opts.recordState,
    });

    let pages = null;
    if (opts.pages !== false && !repo.private) {
      try {
        pages = await repos.enablePages(owner, name, { branch, path: opts.pagesPath || '/', signal: opts.signal });
      } catch (err) {
        log.warn('[github-sync] Pages was not enabled', { code: err.code, status: err.status });
        pages = { error: err.message, url: null };
      }
    }

    return {
      created,
      repo,
      push,
      pages,
      links: repos.shareLinks(owner, name, {
        hasPages: Boolean(pages && pages.url),
        pagesUrl: pages && pages.url ? pages.url : null,
        ideBaseUrl: opts.ideBaseUrl,
      }),
    };
  }

  async function rateLimit(opts = {}) {
    const res = await request('/rate_limit', opts);
    state.rateLimit = {
      limit: res.resources.core.limit,
      remaining: res.resources.core.remaining,
      used: res.resources.core.used,
      reset: res.resources.core.reset * 1000,
      resource: 'core',
    };
    return { ...state.rateLimit, resetAt: new Date(state.rateLimit.reset), search: res.resources.search, graphql: res.resources.graphql };
  }

  loadStored();
  if (cfg.token) setToken(cfg.token, { source: 'pat', persist: persistToken });

  return {
    auth,
    repos,
    sync: { pullProject, pushProject, head: (owner, name, branch = 'main', opts = {}) => headRef(owner, name, branch, opts), publish },
    pullProject,
    pushProject,
    publish,
    rateLimit,
    state: syncState,
    request,
    get token() { return state.token; },
    get rateLimitSnapshot() { return state.rateLimit; },
    get isConnected() { return Boolean(state.token); },
    config: { apiBase, oauthBase, oauthProxyUrl, storageKey, timeoutMs },
  };
}

export default createGitHubSync;
