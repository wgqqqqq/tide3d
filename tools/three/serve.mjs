// Run as "node serve.mjs" from the extracted example directory.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function serve(root, port = 0) {
  const types = {
    '.html': 'text/html;charset=utf-8',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.wasm': 'application/wasm',
    '.gif': 'image/gif',
    '.glb': 'model/gltf-binary',
    '.json': 'application/json',
    '.png': 'image/png',
    '.ts': 'text/plain',
  };
  const server = createServer(async (req, res) => {
    const name = req.url.split('?')[0].slice(1) || 'index.html';
    const type = types[extname(name)];
    if (type && name.split('/').every((part) => /^[a-zA-Z0-9_-][\w.-]*$/.test(part))) {
      try {
        const data = await readFile(join(root, name));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data);
        return;
      } catch {}
    }
    res.writeHead(name === 'favicon.ico' ? 204 : 404).end();
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port + '/', close: () => server.close() };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const root = existsSync(join(dir, 'index.html'))
    ? dir
    : join(dir, '../../target/three-examples');
  const server = await serve(root, Number(process.argv[2] ?? 8049));
  console.log(server.url);
}
