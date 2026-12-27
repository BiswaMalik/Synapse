const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const { startLocalServer } = require('../electron/server');
const {
  STORAGE_PREFIX,
  getSnapshotsDir,
  loadDesktopSettings,
  saveDesktopSettings,
  loadStorageMirror,
  saveStorageMirror,
  saveDailySnapshot,
  countDueFromMirror,
  loadWindowState,
  saveWindowState,
} = require('../electron/storage');

const REPO_ROOT = path.resolve(__dirname, '..');

function httpRequest({ port, path: reqPath, headers = {}, method = 'GET' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('local server serves index.html, health, icons, offline Inter fonts, and rejects bad requests', async () => {
  const started = await startLocalServer(REPO_ROOT, 0);
  try {
    const indexRes = await httpRequest({
      port: started.port,
      path: '/',
      headers: { Host: `localhost:${started.port}` },
    });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers['content-type'], /text\/html/);
    assert.ok(indexRes.body.toString('utf8').includes('SynapseMind'));

    const healthRes = await httpRequest({
      port: started.port,
      path: '/health',
      headers: { Host: `127.0.0.1:${started.port}` },
    });
    assert.equal(healthRes.status, 200);
    assert.deepEqual(JSON.parse(healthRes.body.toString('utf8')), {
      ok: true,
      port: started.port,
    });

    const icoRes = await httpRequest({
      port: started.port,
      path: '/favicon.ico',
      headers: { Host: `localhost:${started.port}` },
    });
    assert.equal(icoRes.status, 200);
    assert.ok(icoRes.body.length > 100);

    // Offline bundled Inter woff2 font
    const fontRes = await httpRequest({
      port: started.port,
      path: '/assets/fonts/Inter-Regular.woff2',
      headers: { Host: `localhost:${started.port}` },
    });
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers['content-type'], 'font/woff2');
    assert.ok(fontRes.body.length > 10000);

    // Reject path traversal / non-allowlisted font paths
    const travRes = await httpRequest({
      port: started.port,
      path: '/assets/fonts/../icon.ico',
      headers: { Host: `localhost:${started.port}` },
    });
    assert.equal(travRes.status, 404);

    // DNS rebinding guard rejects unknown Host headers
    const rebindRes = await httpRequest({
      port: started.port,
      path: '/',
      headers: { Host: 'evil.example.com' },
    });
    assert.equal(rebindRes.status, 403);

    // Non-GET/HEAD methods are rejected
    const postRes = await httpRequest({
      port: started.port,
      path: '/',
      method: 'POST',
      headers: { Host: `localhost:${started.port}` },
    });
    assert.equal(postRes.status, 405);
  } finally {
    await new Promise((r) => started.server.close(r));
  }
});

test('local server falls back to an available port when preferred port is busy', async () => {
  const first = await startLocalServer(REPO_ROOT, 0);
  let second;
  try {
    second = await startLocalServer(REPO_ROOT, first.port);
    assert.notEqual(second.port, first.port);
    assert.ok(second.port > 0);
  } finally {
    await new Promise((r) => first.server.close(r));
    if (second) await new Promise((r) => second.server.close(r));
  }
});

test('storage mirror saves/restores SYNAPSEMIND keys and writes restore-compatible rolling daily snapshots', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-test-'));
  try {
    assert.equal(loadStorageMirror(tmpDir), null);
    assert.equal(saveStorageMirror(tmpDir, { unrelated: 'x' }), false);

    const nodes = [{ id: 'n1', title: 'Test Neuron', practice: 1, last: Date.now(), ivl: 24 }];
    const payload = {
      [STORAGE_PREFIX]: JSON.stringify(nodes),
      [`${STORAGE_PREFIX}_t`]: '1700000000000',
      [`${STORAGE_PREFIX}_cfg`]: '{"speed":1.2}',
      unrelated_secret: 'should-not-be-saved',
    };
    assert.equal(saveStorageMirror(tmpDir, payload, new Date(2026, 11, 27)), true);

    const restored = loadStorageMirror(tmpDir);
    assert.deepEqual(restored, {
      [STORAGE_PREFIX]: payload[STORAGE_PREFIX],
      [`${STORAGE_PREFIX}_t`]: '1700000000000',
      [`${STORAGE_PREFIX}_cfg`]: '{"speed":1.2}',
    });

    // Verify daily snapshot is directly restore-compatible (array of nodes)
    const snapDir = getSnapshotsDir(tmpDir);
    const snapFile = path.join(snapDir, 'synapsemind-2026-12-27.json');
    assert.ok(fs.existsSync(snapFile));
    assert.deepEqual(JSON.parse(fs.readFileSync(snapFile, 'utf8')), nodes);

    // Empty graph must NOT overwrite today's valid snapshot
    assert.equal(saveDailySnapshot(tmpDir, { [STORAGE_PREFIX]: '[]' }, new Date(2026, 11, 27)), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(snapFile, 'utf8')), nodes);

    // Pruning keeps only maxKeep most recent daily snapshots
    saveDailySnapshot(tmpDir, payload, new Date(2026, 11, 28), 2);
    saveDailySnapshot(tmpDir, payload, new Date(2026, 11, 29), 2);
    const remaining = fs.readdirSync(snapDir).sort();
    assert.deepEqual(remaining, ['synapsemind-2026-12-28.json', 'synapsemind-2026-12-29.json']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('desktop settings and background due-count reader work accurately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-desk-'));
  try {
    const defaults = loadDesktopSettings(tmpDir);
    assert.equal(defaults.minimizeToTray, true);
    assert.equal(defaults.launchAtStartup, false);
    assert.equal(defaults.backgroundReminders, true);

    saveDesktopSettings(tmpDir, {
      ...defaults,
      launchAtStartup: true,
      lastNotifiedDate: '2026-12-27',
    });
    const reloaded = loadDesktopSettings(tmpDir);
    assert.equal(reloaded.launchAtStartup, true);
    assert.equal(reloaded.lastNotifiedDate, '2026-12-27');

    const nowMs = new Date(2026, 11, 27, 12, 0, 0).getTime();
    const hour = 36e5;
    const nodes = [
      { id: 'n1', title: 'Due topic', last: nowMs - 48 * hour, ivl: 24, unread: false, main: false },
      { id: 'n2', title: 'Future topic', last: nowMs, ivl: 72, unread: false, main: false },
      { id: 'n3', title: 'Read today', unread: true, readOn: nowMs - hour, main: false },
      { id: 'n4', title: 'Main hub', main: true, unread: false, last: 0, ivl: 24 },
    ];
    saveStorageMirror(tmpDir, { [STORAGE_PREFIX]: JSON.stringify(nodes) }, new Date(nowMs));
    assert.deepEqual(countDueFromMirror(tmpDir, nowMs), {
      dueCount: 1,
      readDueCount: 1,
      totalNodes: 4,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('window state restores visible bounds and resets off-screen positions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-win-'));
  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  try {
    const fakeWin = {
      isDestroyed: () => false,
      isMaximized: () => false,
      getBounds: () => ({ x: 120, y: 80, width: 1300, height: 840 }),
      getNormalBounds: () => ({ x: 120, y: 80, width: 1300, height: 840 }),
    };
    saveWindowState(tmpDir, fakeWin);
    assert.deepEqual(loadWindowState(tmpDir, displays), {
      x: 120,
      y: 80,
      width: 1300,
      height: 840,
      isMaximized: false,
    });

    const offscreenWin = {
      ...fakeWin,
      getBounds: () => ({ x: 3500, y: 200, width: 1200, height: 800 }),
    };
    saveWindowState(tmpDir, offscreenWin);
    const restored = loadWindowState(tmpDir, displays);
    assert.equal(restored.x, undefined);
    assert.equal(restored.y, undefined);
    assert.equal(restored.width, 1200);
    assert.equal(restored.height, 800);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('index.html inline script parses cleanly and md() / parseGaps() handle edge cases safely', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Expected inline <script> block in index.html');
  // Verify valid JS syntax of the full inline script
  new vm.Script(scriptMatch[1]);

  // Extract esc, md, and parseGaps functions for direct unit testing
  const escMatch = scriptMatch[1].match(/const esc=[^\n]+/);
  const parseGapsMatch = scriptMatch[1].match(/function parseGaps\(v\)\{[^\n]+\}/);
  const mdMatch = scriptMatch[1].match(/function md\(src\)\{[\s\S]*?\n\}/);
  assert.ok(escMatch && parseGapsMatch && mdMatch);

  const sandbox = {};
  vm.runInNewContext(`${escMatch[0]}\n${parseGapsMatch[0]}\n${mdMatch[0]}\nthis.md=md;this.parseGaps=parseGaps;`, sandbox);

  // parseGaps validation
  assert.deepEqual(Array.from(sandbox.parseGaps('1, 3, 5, 9, 19, 40, 80')), [1, 3, 5, 9, 19, 40, 80]);
  assert.equal(sandbox.parseGaps('1'), null);
  assert.equal(sandbox.parseGaps('0, -5, abc'), null);

  // md() formatting + XSS prevention
  const rendered = sandbox.md(
    '# Heading\n**bold** `code` [Safe](https://example.com) [Bad](javascript:alert(1))\n- [x] Done\n<script>alert(1)</script>'
  );
  assert.ok(rendered.includes('<h1>Heading</h1>'));
  assert.ok(rendered.includes('<b>bold</b>'));
  assert.ok(rendered.includes('<code>code</code>'));
  assert.ok(rendered.includes('<a href="https://example.com" target="_blank" rel="noopener noreferrer">Safe</a>'));
  assert.ok(rendered.includes('☑ Done'));
  assert.ok(!rendered.includes('<script>'));
  assert.ok(!rendered.includes('href="javascript:'));
});
