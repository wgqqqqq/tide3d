// Only the flat comparison distribution is reachable, and only over loopback.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.css': 'text/css',
  '.txt': 'text/plain;charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
};
export async function serve(port = 0, { sponza = false } = {}) {
  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0].slice(1) || 'index.html';
    const type = types[extname(path)];
    if (type && /^[a-zA-Z0-9_-][\w.-]*$/.test(path)) {
      try {
        const bytes = await readFile(
          sponza && path === 'sponza.glb'
            ? 'target/architecture/scene.glb'
            : 'target/compare/' + path,
        );
        res
          .writeHead(200, {
            'Content-Type': type,
            'Cache-Control': 'no-store',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          })
          .end(bytes);
        return;
      } catch {
        /* fall through to 404 */
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  return { url: 'http://127.0.0.1:' + server.address().port + '/', close: () => server.close() };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await serve(Number(process.argv[2] || 8047));
  console.log(url);
}
