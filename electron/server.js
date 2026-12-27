const http = require('http');
const fs = require('fs');
const path = require('path');

const PREFERRED_PORT = 45892;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const ALLOWED_FONTS = new Set([
  'Inter-Regular.woff2',
  'Inter-SemiBold.woff2',
  'Inter-Bold.woff2',
]);

/**
 * Starts a local loopback HTTP server serving SynapseMind and bundled offline assets.
 * Binding strictly to 127.0.0.1 on a deterministic port keeps the localStorage origin
 * stable across restarts and allows http://localhost:<port> for Google OAuth setup.
 */
function startLocalServer(rootDir, preferredPort = PREFERRED_PORT) {
  const indexPath = path.join(rootDir, 'index.html');
  const iconPngPath = path.join(rootDir, 'assets', 'icon.png');
  const iconIcoPath = path.join(rootDir, 'assets', 'icon.ico');
  const fontsDir = path.join(rootDir, 'assets', 'fonts');

  const serveFile = (res, filePath, contentType, cacheControl = 'no-store') => {
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  };

  let boundPort = preferredPort;

  const server = http.createServer((req, res) => {
    // Reject non-loopback Host headers (DNS rebinding protection)
    const host = (req.headers.host || '').toLowerCase();
    const allowedHosts = new Set([
      `localhost:${boundPort}`,
      `127.0.0.1:${boundPort}`,
    ]);
    if (!allowedHosts.has(host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://localhost:${boundPort}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/' || pathname === '/index.html') {
      serveFile(res, indexPath, MIME_TYPES['.html']);
    } else if (pathname === '/favicon.ico') {
      serveFile(res, iconIcoPath, MIME_TYPES['.ico']);
    } else if (pathname === '/assets/icon.png') {
      serveFile(res, iconPngPath, MIME_TYPES['.png']);
    } else if (pathname.startsWith('/assets/fonts/')) {
      const fontName = pathname.slice('/assets/fonts/'.length);
      if (ALLOWED_FONTS.has(fontName)) {
        serveFile(
          res,
          path.join(fontsDir, fontName),
          MIME_TYPES['.woff2'],
          'public, max-age=31536000, immutable'
        );
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      }
    } else if (pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ ok: true, port: boundPort }));
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });

  const listenOn = (port) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        boundPort = server.address().port;
        resolve({
          server,
          port: boundPort,
          url: `http://localhost:${boundPort}/`,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });

  return listenOn(preferredPort).catch((err) => {
    if (err && err.code === 'EADDRINUSE' && preferredPort !== 0) {
      return listenOn(0);
    }
    throw err;
  });
}

module.exports = { startLocalServer, PREFERRED_PORT };
