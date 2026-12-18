'use strict';

const crypto = require('crypto');
const vm = require('vm');

const COOKIE_NAME = 'hikari_admin_session';
const SESSION_TTL_SECONDS = 86400; // 24 hours
const MAX_UPLOADS_PER_PUBLISH = 15;
const MAX_SINGLE_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_TOTAL_UPLOAD_BYTES = Math.floor(3.9 * 1024 * 1024); // ~3.9 MB (safe under Vercel 4.5 MB limit)
const MAX_DELETES_PER_PUBLISH = 50;
const FAILED_LOGIN_DELAY_MS = 250;

const IMAGE_PATH_REGEX = /^images\/(?:(?:books|gallery)\/)?[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp)$/i;
const REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const CONTENT_HEADER = [
  '/**',
  ' * ============================================================================',
  ' * HIKARI ACADEMY - Admin Content Store (Bilingual: Japanese & Myanmar)',
  ' * ============================================================================',
  ' * Managed via Hikari Academy Web Admin (/admin).',
  ' * Keep both "ja" and "my" filled in and use relative paths under images/.',
  ' * ============================================================================',
  ' */',
  '',
].join('\n');

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function normalizeHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') {
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) {
      out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : String(v);
    }
  }
  return out;
}

function defaultHeaders() {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getConfig(env = process.env) {
  const adminPassword = typeof env.ADMIN_PASSWORD === 'string' ? env.ADMIN_PASSWORD : '';
  const sessionSecret = typeof env.SESSION_SECRET === 'string' ? env.SESSION_SECRET : '';
  const githubToken = typeof env.GITHUB_TOKEN === 'string' ? env.GITHUB_TOKEN.trim() : '';
  const repoFull = typeof env.GITHUB_REPO === 'string' ? env.GITHUB_REPO.trim() : '';
  const branchRaw = typeof env.GITHUB_BRANCH === 'string' ? env.GITHUB_BRANCH.trim() : '';
  const branch = branchRaw || 'main';

  const missingEnv = [];
  if (!adminPassword) missingEnv.push('ADMIN_PASSWORD');
  if (!sessionSecret) missingEnv.push('SESSION_SECRET');
  if (!githubToken) missingEnv.push('GITHUB_TOKEN');
  if (!repoFull) {
    missingEnv.push('GITHUB_REPO');
  } else if (!REPO_REGEX.test(repoFull)) {
    missingEnv.push('GITHUB_REPO (expected owner/repo)');
  }

  let owner = '';
  let repo = '';
  if (REPO_REGEX.test(repoFull)) {
    const parts = repoFull.split('/');
    owner = parts[0];
    repo = parts[1];
  }

  return {
    configured: missingEnv.length === 0,
    missingEnv,
    adminPassword,
    sessionSecret,
    githubToken,
    owner,
    repo,
    repoFull,
    branch,
  };
}

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function verifyPassword(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string' || !input || !expected) {
    return false;
  }
  const inputHash = sha256Digest(input);
  const expectedHash = sha256Digest(expected);
  return crypto.timingSafeEqual(inputHash, expectedHash);
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64');
}

function signSessionToken(secret, nowMs = Date.now()) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('SESSION_SECRET is required');
  }
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + SESSION_TTL_SECONDS;
  const payloadB64 = base64UrlEncode(JSON.stringify({ iat, exp }));
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  return `${payloadB64}.${base64UrlEncode(sig)}`;
}

function verifySessionToken(token, secret, nowMs = Date.now()) {
  if (typeof token !== 'string' || typeof secret !== 'string' || !token || !secret) {
    return { valid: false };
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || token.indexOf('.', dotIdx + 1) !== -1) {
    return { valid: false };
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) {
    return { valid: false };
  }

  let actualSig;
  try {
    actualSig = base64UrlDecode(sigB64);
  } catch (_err) {
    return { valid: false };
  }

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    const nowSec = Math.floor(nowMs / 1000);
    if (
      !isPlainObject(payload) ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.iat > payload.exp ||
      nowSec >= payload.exp
    ) {
      return { valid: false };
    }
    return { valid: true, payload };
  } catch (_err) {
    return { valid: false };
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) {
    return cookies;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_err) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function isSecureRequest(headers, env = process.env) {
  const h = normalizeHeaders(headers);
  const proto = (h['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') {
    return true;
  }
  if (proto === 'http') {
    return false;
  }
  const host = (h['x-forwarded-host'] || h.host || '').toLowerCase();
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) {
    return false;
  }
  return env.NODE_ENV === 'production' || Boolean(env.VERCEL || env.NETLIFY);
}

function buildSessionCookie(value, options = {}) {
  const maxAge = typeof options.maxAge === 'number' ? options.maxAge : SESSION_TTL_SECONDS;
  const secure = Boolean(options.secure);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function isAllowedOrigin(headers) {
  const h = normalizeHeaders(headers);
  const requestHost = (h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase();
  if (!requestHost) {
    return true;
  }
  const originHeader = h.origin || '';
  const refererHeader = h.referer || '';
  const checkUrl = originHeader || refererHeader;
  if (!checkUrl) {
    return true;
  }
  try {
    const parsed = new URL(checkUrl);
    return parsed.host.toLowerCase() === requestHost;
  } catch (_err) {
    return false;
  }
}

function parseContentJs(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('data/content.js is empty');
  }
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { timeout: 200 });
  if (!sandbox.window || !isPlainObject(sandbox.window.HIKARI_CONTENT)) {
    throw new Error('window.HIKARI_CONTENT must be an object');
  }
  return JSON.parse(JSON.stringify(sandbox.window.HIKARI_CONTENT));
}

function serializeContentJs(content) {
  validateContent(content);
  const json = JSON.stringify(content, null, 2)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `${CONTENT_HEADER}window.HIKARI_CONTENT = ${json};\n`;
}

function validateImagePath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 200) {
    return false;
  }
  if (p.includes('..') || p.startsWith('/')) {
    return false;
  }
  return IMAGE_PATH_REGEX.test(p);
}

function validationError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function validateContent(content) {
  if (!isPlainObject(content)) {
    throw validationError('Content must be a JSON object.');
  }
  const requiredObjects = ['meta', 'ui', 'about', 'contact'];
  for (const key of requiredObjects) {
    if (!isPlainObject(content[key])) {
      throw validationError(`content.${key} must be an object.`);
    }
  }
  const requiredArrays = ['stats', 'courses', 'gallery', 'faqs'];
  for (const key of requiredArrays) {
    if (!Array.isArray(content[key])) {
      throw validationError(`content.${key} must be an array.`);
    }
  }
  if (!Array.isArray(content.about.strengths)) {
    throw validationError('content.about.strengths must be an array.');
  }
  if (!Array.isArray(content.about.instructors)) {
    throw validationError('content.about.instructors must be an array.');
  }

  if (content.meta.logoImage && !validateImagePath(content.meta.logoImage)) {
    throw validationError(`Invalid meta.logoImage path: ${content.meta.logoImage}`);
  }
  if (content.meta.heroImage && !validateImagePath(content.meta.heroImage)) {
    throw validationError(`Invalid meta.heroImage path: ${content.meta.heroImage}`);
  }

  content.gallery.forEach((item, idx) => {
    if (!isPlainObject(item)) {
      throw validationError(`gallery[${idx}] must be an object.`);
    }
    if (item.src && !validateImagePath(item.src)) {
      throw validationError(`Invalid gallery[${idx}].src path: ${item.src}`);
    }
  });

  content.courses.forEach((course, idx) => {
    if (!isPlainObject(course)) {
      throw validationError(`courses[${idx}] must be an object.`);
    }
    if (Array.isArray(course.books)) {
      course.books.forEach((book, bIdx) => {
        if (!isPlainObject(book)) {
          throw validationError(`courses[${idx}].books[${bIdx}] must be an object.`);
        }
        if (book.image && !validateImagePath(book.image)) {
          throw validationError(`Invalid courses[${idx}].books[${bIdx}].image path: ${book.image}`);
        }
      });
    }
  });

  if (content.services !== undefined) {
    if (!isPlainObject(content.services)) {
      throw validationError('content.services must be an object.');
    }
    if (content.services.items !== undefined && !Array.isArray(content.services.items)) {
      throw validationError('content.services.items must be an array.');
    }
    if (content.services.whyChoose !== undefined && !Array.isArray(content.services.whyChoose)) {
      throw validationError('content.services.whyChoose must be an array.');
    }
  }

  if (content.studyInJapan !== undefined) {
    if (!isPlainObject(content.studyInJapan)) {
      throw validationError('content.studyInJapan must be an object.');
    }
    ['intakes', 'cities', 'documents'].forEach((k) => {
      if (content.studyInJapan[k] !== undefined && !Array.isArray(content.studyInJapan[k])) {
        throw validationError(`content.studyInJapan.${k} must be an array.`);
      }
    });
  }

  return content;
}

function collectReferencedImages(content) {
  const refs = new Set();
  if (!isPlainObject(content)) {
    return refs;
  }
  if (isPlainObject(content.meta)) {
    if (typeof content.meta.logoImage === 'string' && content.meta.logoImage) {
      refs.add(content.meta.logoImage);
    }
    if (typeof content.meta.heroImage === 'string' && content.meta.heroImage) {
      refs.add(content.meta.heroImage);
    }
  }
  if (Array.isArray(content.gallery)) {
    for (const item of content.gallery) {
      if (isPlainObject(item) && typeof item.src === 'string' && item.src) {
        refs.add(item.src);
      }
    }
  }
  if (Array.isArray(content.courses)) {
    for (const course of content.courses) {
      if (isPlainObject(course) && Array.isArray(course.books)) {
        for (const book of course.books) {
          if (isPlainObject(book) && typeof book.image === 'string' && book.image) {
            refs.add(book.image);
          }
        }
      }
    }
  }
  return refs;
}

function sanitizeBase64Image(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw validationError('Upload base64 data is required.');
  }
  let clean = raw.trim();
  const dataUriMatch = clean.match(/^data:image\/(?:jpeg|jpg|png|webp);base64,(.+)$/i);
  if (dataUriMatch) {
    clean = dataUriMatch[1];
  }
  clean = clean.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw validationError('Upload contains invalid base64 image data.');
  }
  const buf = Buffer.from(clean, 'base64');
  if (buf.length === 0) {
    throw validationError('Uploaded image cannot be empty.');
  }
  return { base64: clean, byteLength: buf.length };
}

function validatePublishPayload(body) {
  if (!isPlainObject(body)) {
    throw validationError('Request body must be a JSON object.');
  }
  const content = validateContent(body.content);

  const rawUploads = body.uploads === undefined ? [] : body.uploads;
  if (!Array.isArray(rawUploads)) {
    throw validationError('uploads must be an array.');
  }
  if (rawUploads.length > MAX_UPLOADS_PER_PUBLISH) {
    throw validationError(`Too many uploads in one publish (max ${MAX_UPLOADS_PER_PUBLISH}).`);
  }

  const uploads = [];
  const uploadPaths = new Set();
  let totalUploadBytes = 0;

  for (let i = 0; i < rawUploads.length; i += 1) {
    const item = rawUploads[i];
    if (!isPlainObject(item)) {
      throw validationError(`uploads[${i}] must be an object.`);
    }
    if (!validateImagePath(item.path)) {
      throw validationError(`Invalid upload image path: ${item.path}`);
    }
    if (uploadPaths.has(item.path)) {
      throw validationError(`Duplicate upload path: ${item.path}`);
    }
    const { base64, byteLength } = sanitizeBase64Image(item.base64);
    if (byteLength > MAX_SINGLE_UPLOAD_BYTES) {
      throw validationError(`Image "${item.path}" exceeds 2 MB limit.`);
    }
    totalUploadBytes += byteLength;
    if (totalUploadBytes > MAX_TOTAL_UPLOAD_BYTES) {
      throw validationError('Total upload size exceeds 3.9 MB per publish. Please publish in smaller batches.');
    }
    uploadPaths.add(item.path);
    uploads.push({ path: item.path, base64, byteLength });
  }

  const rawDeletes = body.deletes === undefined ? [] : body.deletes;
  if (!Array.isArray(rawDeletes)) {
    throw validationError('deletes must be an array.');
  }
  if (rawDeletes.length > MAX_DELETES_PER_PUBLISH) {
    throw validationError(`Too many deletions in one publish (max ${MAX_DELETES_PER_PUBLISH}).`);
  }

  const referenced = collectReferencedImages(content);
  const deletes = [];
  const deleteSet = new Set();

  for (let i = 0; i < rawDeletes.length; i += 1) {
    const p = rawDeletes[i];
    if (!validateImagePath(p)) {
      throw validationError(`Invalid delete image path: ${p}`);
    }
    if (uploadPaths.has(p)) {
      throw validationError(`Image "${p}" cannot be both uploaded and deleted.`);
    }
    if (referenced.has(p)) {
      throw validationError(`Cannot delete "${p}" because it is still referenced in site content.`);
    }
    if (!deleteSet.has(p)) {
      deleteSet.add(p);
      deletes.push(p);
    }
  }

  let commitMessage = typeof body.commitMessage === 'string' ? body.commitMessage : '';
  commitMessage = commitMessage.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  if (!commitMessage) {
    commitMessage = 'Update site content via Hikari Admin';
  }

  const rawContentSha = typeof body.contentSha === 'string' ? body.contentSha.trim() : '';
  const contentSha = /^[a-f0-9]{40}$/i.test(rawContentSha) ? rawContentSha : '';

  return { content, uploads, deletes, commitMessage, contentSha };
}

function gitBlobSha(contentStr) {
  const buf = Buffer.from(String(contentStr), 'utf8');
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

async function githubRequest(config, apiPath, options = {}, fetchImpl = global.fetch) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in this runtime');
  }
  const url = `https://api.github.com${apiPath}`;
  const signal =
    options.signal ||
    (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(15000)
      : undefined);

  const res = await fetchImpl(url, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${config.githubToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'hikari-academy-admin',
      ...(options.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    ...(signal ? { signal } : {}),
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_err) {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const msg = (data && data.message) || `GitHub API error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.githubData = data;
    throw err;
  }

  return data;
}

async function fetchRepoContent(config, fetchImpl = global.fetch) {
  const encodedBranch = encodeURIComponent(config.branch);
  const fileRes = await githubRequest(
    config,
    `/repos/${config.owner}/${config.repo}/contents/data/content.js?ref=${encodedBranch}`,
    {},
    fetchImpl
  );

  const rawBase64 = String(fileRes.content || '').replace(/\s+/g, '');
  const source = Buffer.from(rawBase64, 'base64').toString('utf8');
  const content = parseContentJs(source);

  const treeRes = await githubRequest(
    config,
    `/repos/${config.owner}/${config.repo}/git/trees/${encodedBranch}?recursive=1`,
    {},
    fetchImpl
  );

  const images = Array.isArray(treeRes.tree)
    ? treeRes.tree
        .filter((entry) => entry && entry.type === 'blob' && validateImagePath(entry.path))
        .map((entry) => entry.path)
        .sort()
    : [];

  return {
    content,
    sha: fileRes.sha || '',
    branch: config.branch,
    repo: config.repoFull,
    images,
  };
}

async function publishAtomicCommit(config, payload, fetchImpl = global.fetch) {
  const validated = validatePublishPayload(payload);
  const serializedContent = serializeContentJs(validated.content);
  const encodedBranch = encodeURIComponent(config.branch);
  const computedContentSha = gitBlobSha(serializedContent);

  // Fast path: text-only edit uses a single GitHub Contents API PUT call
  if (validated.uploads.length === 0 && validated.deletes.length === 0) {
    const contentPath = `/repos/${config.owner}/${config.repo}/contents/data/content.js`;
    const contentBase64 = Buffer.from(serializedContent, 'utf8').toString('base64');

    async function fetchLatestFileSha() {
      try {
        const fileRes = await githubRequest(
          config,
          `${contentPath}?ref=${encodedBranch}`,
          {},
          fetchImpl
        );
        return fileRes.sha || '';
      } catch (err) {
        if (err.status === 404) {
          const notFoundErr = new Error(
            `GitHub branch "${config.branch}" or data/content.js was not found in ${config.repoFull}. Create the branch on GitHub first or update GITHUB_BRANCH.`
          );
          notFoundErr.status = 400;
          throw notFoundErr;
        }
        throw err;
      }
    }

    async function putContentFile(sha) {
      return githubRequest(
        config,
        contentPath,
        {
          method: 'PUT',
          body: {
            message: validated.commitMessage,
            content: contentBase64,
            branch: config.branch,
            ...(sha ? { sha } : {}),
          },
        },
        fetchImpl
      );
    }

    let targetSha = validated.contentSha || (await fetchLatestFileSha());
    let putRes;
    try {
      putRes = await putContentFile(targetSha);
    } catch (err) {
      if (err.status === 409 || err.status === 422) {
        targetSha = await fetchLatestFileSha();
        putRes = await putContentFile(targetSha);
      } else if (err.status === 404) {
        const notFoundErr = new Error(
          `GitHub branch "${config.branch}" was not found in ${config.repoFull}. Create the branch on GitHub first or update GITHUB_BRANCH.`
        );
        notFoundErr.status = 400;
        throw notFoundErr;
      } else {
        throw err;
      }
    }

    const commitSha = (putRes.commit && putRes.commit.sha) || '';
    const commitUrl =
      (putRes.commit && putRes.commit.html_url) ||
      `https://github.com/${config.repoFull}/commit/${commitSha}`;
    const newContentSha = (putRes.content && putRes.content.sha) || computedContentSha;

    return {
      ok: true,
      commitSha,
      commitUrl,
      contentSha: newContentSha,
      branch: config.branch,
      uploadedCount: 0,
      deletedCount: 0,
    };
  }

  // Optimized atomic path when uploading or deleting images:
  // 1. Get latest commit SHA and base tree SHA in 1 call
  let commitData;
  try {
    commitData = await githubRequest(
      config,
      `/repos/${config.owner}/${config.repo}/commits/${encodedBranch}`,
      {},
      fetchImpl
    );
  } catch (err) {
    if (err.status === 404 || err.status === 422) {
      const notFoundErr = new Error(
        `GitHub branch "${config.branch}" was not found in ${config.repoFull}. Create the branch on GitHub first or update GITHUB_BRANCH.`
      );
      notFoundErr.status = 400;
      throw notFoundErr;
    }
    throw err;
  }

  const latestCommitSha = commitData.sha;
  const baseTreeSha = commitData.commit && commitData.commit.tree && commitData.commit.tree.sha;
  if (!latestCommitSha || !baseTreeSha) {
    throw new Error('Unable to resolve latest commit or base tree SHA from GitHub.');
  }

  // 2. Create blobs for uploaded images in parallel
  const uploadEntries = await Promise.all(
    validated.uploads.map(async (upload) => {
      const blob = await githubRequest(
        config,
        `/repos/${config.owner}/${config.repo}/git/blobs`,
        {
          method: 'POST',
          body: { content: upload.base64, encoding: 'base64' },
        },
        fetchImpl
      );
      return {
        path: upload.path,
        mode: '100644',
        type: 'blob',
        sha: blob.sha,
      };
    })
  );

  // 3. Include data/content.js inline and mark deleted unused images with sha: null
  const treeEntries = [
    ...uploadEntries,
    {
      path: 'data/content.js',
      mode: '100644',
      type: 'blob',
      content: serializedContent,
    },
    ...validated.deletes.map((deletePath) => ({
      path: deletePath,
      mode: '100644',
      type: 'blob',
      sha: null,
    })),
  ];

  // 4. Create new tree
  const newTree = await githubRequest(
    config,
    `/repos/${config.owner}/${config.repo}/git/trees`,
    {
      method: 'POST',
      body: {
        base_tree: baseTreeSha,
        tree: treeEntries,
      },
    },
    fetchImpl
  );

  // 5. Create commit
  const newCommit = await githubRequest(
    config,
    `/repos/${config.owner}/${config.repo}/git/commits`,
    {
      method: 'POST',
      body: {
        message: validated.commitMessage,
        tree: newTree.sha,
        parents: [latestCommitSha],
      },
    },
    fetchImpl
  );

  // 6. Fast-forward branch ref
  await githubRequest(
    config,
    `/repos/${config.owner}/${config.repo}/git/refs/heads/${encodedBranch}`,
    {
      method: 'PATCH',
      body: {
        sha: newCommit.sha,
        force: false,
      },
    },
    fetchImpl
  );

  return {
    ok: true,
    commitSha: newCommit.sha,
    commitUrl: `https://github.com/${config.repoFull}/commit/${newCommit.sha}`,
    contentSha: computedContentSha,
    branch: config.branch,
    uploadedCount: validated.uploads.length,
    deletedCount: validated.deletes.length,
  };
}

function getAuthenticatedSession(headers, config, nowMs = Date.now()) {
  const h = normalizeHeaders(headers);
  const cookies = parseCookies(h.cookie || '');
  const token = cookies[COOKIE_NAME] || '';
  if (!config.sessionSecret) {
    return { valid: false };
  }
  return verifySessionToken(token, config.sessionSecret, nowMs);
}

async function handleAuth(req, deps = {}) {
  const env = deps.env || process.env;
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  const headers = normalizeHeaders(req.headers);
  const method = String(req.method || 'GET').toUpperCase();
  const config = getConfig(env);
  const baseHeaders = defaultHeaders();
  const secure = isSecureRequest(headers, env);

  if (method === 'GET') {
    const session = config.configured ? getAuthenticatedSession(headers, config, nowMs) : { valid: false };
    return {
      status: 200,
      headers: baseHeaders,
      body: {
        authenticated: Boolean(session.valid),
        configured: config.configured,
        missingEnv: config.missingEnv,
        branch: config.branch,
        repo: config.repoFull,
      },
    };
  }

  if (method === 'DELETE') {
    if (!isAllowedOrigin(headers)) {
      return { status: 403, headers: baseHeaders, body: { error: 'Forbidden origin.' } };
    }
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        'Set-Cookie': buildSessionCookie('', { maxAge: 0, secure }),
      },
      body: { authenticated: false },
    };
  }

  if (method === 'POST') {
    if (!isAllowedOrigin(headers)) {
      return { status: 403, headers: baseHeaders, body: { error: 'Forbidden origin.' } };
    }
    if (!config.configured) {
      return {
        status: 503,
        headers: baseHeaders,
        body: {
          error: `Server is not configured. Missing environment variables: ${config.missingEnv.join(', ')}`,
          configured: false,
          missingEnv: config.missingEnv,
        },
      };
    }

    const password = isPlainObject(req.body) && typeof req.body.password === 'string' ? req.body.password : '';
    if (!verifyPassword(password, config.adminPassword)) {
      const failDelay = typeof deps.failDelayMs === 'number' ? deps.failDelayMs : FAILED_LOGIN_DELAY_MS;
      if (failDelay > 0) {
        await delay(failDelay);
      }
      return {
        status: 401,
        headers: baseHeaders,
        body: { error: 'Incorrect password.' },
      };
    }

    const token = signSessionToken(config.sessionSecret, nowMs);
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        'Set-Cookie': buildSessionCookie(token, { maxAge: SESSION_TTL_SECONDS, secure }),
      },
      body: {
        authenticated: true,
        configured: true,
        branch: config.branch,
        repo: config.repoFull,
      },
    };
  }

  return { status: 405, headers: { ...baseHeaders, Allow: 'GET, POST, DELETE' }, body: { error: 'Method not allowed.' } };
}

async function handleContent(req, deps = {}) {
  const env = deps.env || process.env;
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  const fetchImpl = deps.fetchImpl || global.fetch;
  const headers = normalizeHeaders(req.headers);
  const method = String(req.method || 'GET').toUpperCase();
  const config = getConfig(env);
  const baseHeaders = defaultHeaders();

  if (method !== 'GET') {
    return { status: 405, headers: { ...baseHeaders, Allow: 'GET' }, body: { error: 'Method not allowed.' } };
  }
  if (!config.configured) {
    return {
      status: 503,
      headers: baseHeaders,
      body: { error: `Server is not configured. Missing: ${config.missingEnv.join(', ')}` },
    };
  }
  if (!getAuthenticatedSession(headers, config, nowMs).valid) {
    return { status: 401, headers: baseHeaders, body: { error: 'Authentication required.' } };
  }

  try {
    const data = await fetchRepoContent(config, fetchImpl);
    return { status: 200, headers: baseHeaders, body: data };
  } catch (err) {
    const status = err.status === 404 ? 404 : 502;
    return {
      status,
      headers: baseHeaders,
      body: { error: err.message || 'Failed to load content from GitHub.' },
    };
  }
}

async function handlePublish(req, deps = {}) {
  const env = deps.env || process.env;
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  const fetchImpl = deps.fetchImpl || global.fetch;
  const headers = normalizeHeaders(req.headers);
  const method = String(req.method || 'POST').toUpperCase();
  const config = getConfig(env);
  const baseHeaders = defaultHeaders();

  if (method !== 'POST') {
    return { status: 405, headers: { ...baseHeaders, Allow: 'POST' }, body: { error: 'Method not allowed.' } };
  }
  if (!isAllowedOrigin(headers)) {
    return { status: 403, headers: baseHeaders, body: { error: 'Forbidden origin.' } };
  }
  if (!config.configured) {
    return {
      status: 503,
      headers: baseHeaders,
      body: { error: `Server is not configured. Missing: ${config.missingEnv.join(', ')}` },
    };
  }
  if (!getAuthenticatedSession(headers, config, nowMs).valid) {
    return { status: 401, headers: baseHeaders, body: { error: 'Authentication required. Please sign in again.' } };
  }

  try {
    const result = await publishAtomicCommit(config, req.body, fetchImpl);
    return { status: 200, headers: baseHeaders, body: result };
  } catch (err) {
    const status = err.status === 400 ? 400 : 502;
    return {
      status,
      headers: baseHeaders,
      body: { error: err.message || 'Failed to publish changes to GitHub.' },
    };
  }
}

async function readNodeRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
    return req.body;
  }
  if (typeof req.on !== 'function' || req.readableEnded) {
    return {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

function toVercelHandler(handlerFn, deps = {}) {
  return async function vercelHandler(req, res) {
    let body = {};
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      try {
        body = await readNodeRequestBody(req);
      } catch (_err) {
        res.statusCode = 400;
        for (const [k, v] of Object.entries(defaultHeaders())) {
          res.setHeader(k, v);
        }
        res.end(JSON.stringify({ error: 'Invalid JSON request body.' }));
        return;
      }
    }

    const result = await handlerFn(
      {
        method,
        headers: req.headers || {},
        body,
      },
      deps
    );

    res.statusCode = result.status;
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) {
        res.setHeader(k, v);
      }
    }
    res.end(JSON.stringify(result.body));
  };
}

function toNetlifyHandler(handlerFn, deps = {}) {
  return async function netlifyHandler(event) {
    const method = String(event.httpMethod || 'GET').toUpperCase();
    let body = {};
    if ((method === 'POST' || method === 'PUT' || method === 'PATCH') && event.body) {
      try {
        const raw = event.isBase64Encoded
          ? Buffer.from(event.body, 'base64').toString('utf8')
          : String(event.body);
        body = raw.trim() ? JSON.parse(raw) : {};
      } catch (_err) {
        return {
          statusCode: 400,
          headers: defaultHeaders(),
          body: JSON.stringify({ error: 'Invalid JSON request body.' }),
        };
      }
    }

    const result = await handlerFn(
      {
        method,
        headers: event.headers || {},
        body,
      },
      deps
    );

    return {
      statusCode: result.status,
      headers: result.headers || defaultHeaders(),
      body: JSON.stringify(result.body),
    };
  };
}

module.exports = {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  MAX_UPLOADS_PER_PUBLISH,
  MAX_SINGLE_UPLOAD_BYTES,
  MAX_TOTAL_UPLOAD_BYTES,
  getConfig,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
  parseCookies,
  isSecureRequest,
  buildSessionCookie,
  isAllowedOrigin,
  parseContentJs,
  serializeContentJs,
  validateImagePath,
  validateContent,
  collectReferencedImages,
  validatePublishPayload,
  fetchRepoContent,
  publishAtomicCommit,
  handleAuth,
  handleContent,
  handlePublish,
  toVercelHandler,
  toNetlifyHandler,
};
