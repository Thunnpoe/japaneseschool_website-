'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../api/_lib/admin-core');

const BASE_ENV = {
  ADMIN_PASSWORD: 'correct-horse-battery-staple',
  SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
  GITHUB_TOKEN: 'github_pat_test_token',
  GITHUB_REPO: 'Thunnpoe/japaneseschool_website-',
  GITHUB_BRANCH: 'admin-test',
  NODE_ENV: 'production',
};

function makeMinimalValidContent() {
  return {
    meta: {
      brandEn: 'Hikari Academy',
      logoImage: 'images/logo.jpg',
      heroImage: 'images/hero-classroom.jpg',
    },
    ui: { nav: {}, labels: {}, toasts: {}, sections: {} },
    stats: [],
    about: { mission: { ja: '', my: '' }, strengths: [], instructors: [] },
    courses: [
      {
        id: 'course-n5',
        level: 'N5',
        books: [{ image: 'images/books/book-kanji.jpg' }],
      },
    ],
    gallery: [{ id: 'gal-1', src: 'images/gallery/lesson.jpg' }],
    faqs: [],
    contact: { email: 'info@example.com' },
  };
}

test('verifyPassword performs constant-time match', () => {
  assert.equal(core.verifyPassword('secret123', 'secret123'), true);
  assert.equal(core.verifyPassword('secret124', 'secret123'), false);
  assert.equal(core.verifyPassword('', 'secret123'), false);
  assert.equal(core.verifyPassword('secret123', ''), false);
});

test('signSessionToken and verifySessionToken handle valid, tampered, and expired tokens', () => {
  const now = 1_700_000_000_000;
  const token = core.signSessionToken(BASE_ENV.SESSION_SECRET, now);

  const ok = core.verifySessionToken(token, BASE_ENV.SESSION_SECRET, now + 60_000);
  assert.equal(ok.valid, true);

  const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
  assert.equal(core.verifySessionToken(tampered, BASE_ENV.SESSION_SECRET, now + 60_000).valid, false);

  const wrongSecret = core.verifySessionToken(token, 'wrong-secret', now + 60_000);
  assert.equal(wrongSecret.valid, false);

  const expired = core.verifySessionToken(
    token,
    BASE_ENV.SESSION_SECRET,
    now + core.SESSION_TTL_SECONDS * 1000
  );
  assert.equal(expired.valid, false);
});

test('parseContentJs and serializeContentJs lossless round-trip on actual data/content.js', () => {
  const filePath = path.join(__dirname, '..', 'data', 'content.js');
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = core.parseContentJs(raw);

  assert.equal(parsed.meta.brandEn, 'HIKARI ACADEMY');
  assert.equal(parsed.meta.logoImage, 'images/logo.jpg');
  assert.equal(parsed.meta.heroImage, 'images/main-classroom.jpg');
  assert.ok(Array.isArray(parsed.courses) && parsed.courses.length >= 4);

  const serialized = core.serializeContentJs(parsed);
  const reparsed = core.parseContentJs(serialized);
  assert.deepEqual(reparsed, parsed);
});

test('validatePublishPayload enforces path rules, reference safety, and upload limits', () => {
  const validB64 = Buffer.from('fake-jpeg-bytes').toString('base64');

  // Path traversal
  assert.throws(
    () =>
      core.validatePublishPayload({
        content: makeMinimalValidContent(),
        uploads: [{ path: 'images/../evil.jpg', base64: validB64 }],
      }),
    /Invalid upload image path/
  );

  // Bad extension (svg)
  assert.throws(
    () =>
      core.validatePublishPayload({
        content: makeMinimalValidContent(),
        uploads: [{ path: 'images/gallery/evil.svg', base64: validB64 }],
      }),
    /Invalid upload image path/
  );

  // Deleting referenced image
  assert.throws(
    () =>
      core.validatePublishPayload({
        content: makeMinimalValidContent(),
        deletes: ['images/gallery/lesson.jpg'],
      }),
    /still referenced/
  );

  // Oversized single upload (> 2 MB)
  const bigB64 = Buffer.alloc(core.MAX_SINGLE_UPLOAD_BYTES + 10, 1).toString('base64');
  assert.throws(
    () =>
      core.validatePublishPayload({
        content: makeMinimalValidContent(),
        uploads: [{ path: 'images/gallery/huge.jpg', base64: bigB64 }],
      }),
    /exceeds 2 MB limit/
  );

  // Valid payload with unreferenced delete
  const validated = core.validatePublishPayload({
    content: makeMinimalValidContent(),
    uploads: [{ path: 'images/gallery/new-photo.jpg', base64: validB64 }],
    deletes: ['images/gallery/unused.jpg'],
    commitMessage: 'Line1\nLine2',
  });
  assert.equal(validated.uploads.length, 1);
  assert.equal(validated.deletes.length, 1);
  assert.equal(validated.commitMessage, 'Line1 Line2');
});

test('handleAuth works across Vercel and Netlify adapters (login, check, logout)', async () => {
  const deps = { env: BASE_ENV, failDelayMs: 0, now: () => 1_700_000_000_000 };
  const netlifyAuth = core.toNetlifyHandler(core.handleAuth, deps);
  const vercelAuth = core.toVercelHandler(core.handleAuth, deps);

  // Wrong password via Netlify adapter
  const badRes = await netlifyAuth({
    httpMethod: 'POST',
    headers: { host: 'hikari.netlify.app', origin: 'https://hikari.netlify.app' },
    body: JSON.stringify({ password: 'wrong' }),
  });
  assert.equal(badRes.statusCode, 401);

  // Correct password via Netlify adapter
  const okRes = await netlifyAuth({
    httpMethod: 'POST',
    headers: {
      host: 'hikari.netlify.app',
      origin: 'https://hikari.netlify.app',
      'x-forwarded-proto': 'https',
    },
    body: JSON.stringify({ password: BASE_ENV.ADMIN_PASSWORD }),
  });
  assert.equal(okRes.statusCode, 200);
  const setCookie = okRes.headers['Set-Cookie'];
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('SameSite=Strict'));
  assert.ok(setCookie.includes('Secure'));
  const cookiePair = setCookie.split(';')[0];

  // Cross-origin POST rejected
  const csrfRes = await netlifyAuth({
    httpMethod: 'POST',
    headers: { host: 'hikari.netlify.app', origin: 'https://evil.example' },
    body: JSON.stringify({ password: BASE_ENV.ADMIN_PASSWORD }),
  });
  assert.equal(csrfRes.statusCode, 403);

  // Verify GET session via Vercel adapter
  let capturedStatus = 0;
  const capturedHeaders = {};
  let capturedBody = '';
  await vercelAuth(
    {
      method: 'GET',
      headers: { host: 'hikari.vercel.app', cookie: cookiePair },
    },
    {
      setHeader(k, v) {
        capturedHeaders[k] = v;
      },
      end(str) {
        capturedBody = str;
      },
      set statusCode(code) {
        capturedStatus = code;
      },
      get statusCode() {
        return capturedStatus;
      },
    }
  );
  assert.equal(capturedStatus, 200);
  assert.equal(JSON.parse(capturedBody).authenticated, true);
  assert.equal(capturedHeaders['Cache-Control'], 'no-store');

  // Logout via Netlify adapter
  const logoutRes = await netlifyAuth({
    httpMethod: 'DELETE',
    headers: { host: 'hikari.netlify.app', origin: 'https://hikari.netlify.app' },
  });
  assert.equal(logoutRes.statusCode, 200);
  assert.ok(logoutRes.headers['Set-Cookie'].includes('Max-Age=0'));
});

test('handleContent & handlePublish enforce auth and execute 7-step atomic GitHub commit', async () => {
  const now = 1_700_000_000_000;
  const token = core.signSessionToken(BASE_ENV.SESSION_SECRET, now);
  const cookieHeader = `${core.COOKIE_NAME}=${token}`;
  const rawContentJs = fs.readFileSync(path.join(__dirname, '..', 'data', 'content.js'), 'utf8');

  // Unauthenticated content fetch returns 401
  const unauthContent = await core.handleContent(
    { method: 'GET', headers: { host: 'example.com' } },
    { env: BASE_ENV, now: () => now }
  );
  assert.equal(unauthContent.status, 401);

  // Mock fetch for handleContent
  const contentCalls = [];
  const mockContentFetch = async (url) => {
    contentCalls.push(url);
    if (url.includes('/contents/data/content.js')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            sha: 'file-sha-1',
            content: Buffer.from(rawContentJs, 'utf8').toString('base64'),
          }),
      };
    }
    if (url.includes('/git/trees/')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            tree: [
              { type: 'blob', path: 'images/logo.jpg' },
              { type: 'blob', path: 'images/gallery/lesson.jpg' },
              { type: 'blob', path: 'index.html' },
            ],
          }),
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const loaded = await core.handleContent(
    { method: 'GET', headers: { host: 'example.com', cookie: cookieHeader } },
    { env: BASE_ENV, now: () => now, fetchImpl: mockContentFetch }
  );
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.body.images, ['images/gallery/lesson.jpg', 'images/logo.jpg']);
  assert.equal(loaded.body.branch, 'admin-test');

  // Fast path: text-only publish uses a single Contents API PUT call when contentSha is passed
  const textPublishCalls = [];
  const existingSha = 'a'.repeat(40);
  const newContentSha = 'b'.repeat(40);
  const mockTextPublishFetch = async (url, init) => {
    textPublishCalls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/contents/data/content.js') && init.method === 'PUT') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            content: { sha: newContentSha },
            commit: { sha: 'commit-text-1', html_url: 'https://github.com/Thunnpoe/japaneseschool_website-/commit/commit-text-1' },
          }),
      };
    }
    throw new Error('Unexpected text publish URL: ' + url);
  };

  const textPublishRes = await core.handlePublish(
    {
      method: 'POST',
      headers: { host: 'example.com', origin: 'https://example.com', cookie: cookieHeader },
      body: {
        content: makeMinimalValidContent(),
        contentSha: existingSha,
        uploads: [],
        deletes: [],
        commitMessage: 'Fast text update',
      },
    },
    { env: BASE_ENV, now: () => now, fetchImpl: mockTextPublishFetch }
  );
  assert.equal(textPublishRes.status, 200);
  assert.equal(textPublishRes.body.ok, true);
  assert.equal(textPublishRes.body.commitSha, 'commit-text-1');
  assert.equal(textPublishRes.body.contentSha, newContentSha);
  assert.equal(textPublishCalls.length, 1);
  assert.equal(textPublishCalls[0].body.sha, existingSha);
  assert.equal(textPublishCalls[0].body.branch, 'admin-test');

  // Optimized atomic commit in handlePublish when uploads/deletes exist
  const publishCalls = [];
  let blobCounter = 0;
  const mockPublishFetch = async (url, init) => {
    publishCalls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/commits/admin-test') && init.method === 'GET') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ sha: 'commit-0', commit: { tree: { sha: 'tree-0' } } }),
      };
    }
    if (url.endsWith('/git/blobs')) {
      blobCounter += 1;
      return { ok: true, status: 201, text: async () => JSON.stringify({ sha: 'blob-' + blobCounter }) };
    }
    if (url.endsWith('/git/trees')) {
      return { ok: true, status: 201, text: async () => JSON.stringify({ sha: 'tree-new' }) };
    }
    if (url.endsWith('/git/commits')) {
      return { ok: true, status: 201, text: async () => JSON.stringify({ sha: 'commit-new' }) };
    }
    if (url.endsWith('/git/refs/heads/admin-test') && init.method === 'PATCH') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ref: 'refs/heads/admin-test' }) };
    }
    throw new Error('Unexpected publish URL: ' + url);
  };

  const publishRes = await core.handlePublish(
    {
      method: 'POST',
      headers: { host: 'example.com', origin: 'https://example.com', cookie: cookieHeader },
      body: {
        content: makeMinimalValidContent(),
        uploads: [{ path: 'images/gallery/added.jpg', base64: Buffer.from('img').toString('base64') }],
        deletes: ['images/gallery/old-unused.jpg'],
        commitMessage: 'Test atomic publish',
      },
    },
    { env: BASE_ENV, now: () => now, fetchImpl: mockPublishFetch }
  );

  assert.equal(publishRes.status, 200);
  assert.equal(publishRes.body.ok, true);
  assert.equal(publishRes.body.commitSha, 'commit-new');
  assert.match(publishRes.body.contentSha, /^[a-f0-9]{40}$/);
  assert.equal(publishRes.body.uploadedCount, 1);
  assert.equal(publishRes.body.deletedCount, 1);

  const treeReq = publishCalls.find((c) => c.url.endsWith('/git/trees'));
  assert.ok(treeReq);
  assert.equal(treeReq.body.base_tree, 'tree-0');
  assert.equal(treeReq.body.tree.length, 3);
  assert.equal(treeReq.body.tree[0].path, 'images/gallery/added.jpg');
  assert.equal(treeReq.body.tree[0].sha, 'blob-1');
  assert.equal(treeReq.body.tree[1].path, 'data/content.js');
  assert.ok(typeof treeReq.body.tree[1].content === 'string' && treeReq.body.tree[1].content.includes('window.HIKARI_CONTENT'));
  assert.equal(treeReq.body.tree[2].path, 'images/gallery/old-unused.jpg');
  assert.equal(treeReq.body.tree[2].sha, null);
});
