const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { startLocalServer } = require('../electron/server');
const {
  STORAGE_PREFIX,
  loadStorageMirror,
  saveStorageMirror,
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

test('local server serves index.html, health, icons, and rejects bad Host headers', async () => {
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

test('storage mirror saves and restores only SYNAPSEMIND_GRAPH_DATA_V2* keys', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-test-'));
  try {
    assert.equal(loadStorageMirror(tmpDir), null);

    // Must not save if main graph key is missing
    assert.equal(saveStorageMirror(tmpDir, { unrelated: 'x' }), false);

    const payload = {
      [STORAGE_PREFIX]: JSON.stringify([{ id: 'n1', title: 'Test Neuron' }]),
      [`${STORAGE_PREFIX}_t`]: '1700000000000',
      [`${STORAGE_PREFIX}_cfg`]: '{"speed":1.2}',
      unrelated_secret: 'should-not-be-saved',
    };
    assert.equal(saveStorageMirror(tmpDir, payload), true);

    const restored = loadStorageMirror(tmpDir);
    assert.deepEqual(restored, {
      [STORAGE_PREFIX]: payload[STORAGE_PREFIX],
      [`${STORAGE_PREFIX}_t`]: '1700000000000',
      [`${STORAGE_PREFIX}_cfg`]: '{"speed":1.2}',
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

    // Simulate unplugged secondary monitor (off-screen coords)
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
