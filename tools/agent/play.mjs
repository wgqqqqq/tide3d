// Serve a trusted local TypeScript game. Refresh to rebuild application code.
import { createServer } from 'node:http';
import { build } from './host.mjs';
import { boot, files } from './web.mjs';
const entry = process.argv[2] ?? 'examples/alpha-1/main.ts';
const assets = await files((await build(entry)).bundle);
assets.get('/')[1] +=
  '<script type=module>(' +
  boot.toString() +
  ')().catch(e=>{document.body.textContent=String(e);document.body.style.color="white";throw e})</script>';
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const file = assets.get(req.url);
  if (!file) return res.writeHead(404).end();
  try {
    const body = req.url === '/bundle.js' ? (await build(entry)).bundle : file[1];
    res.writeHead(200, { 'Content-Type': file[0] }).end(body);
  } catch (e) {
    console.error(e);
    res.writeHead(500).end();
  }
});
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
  console.log('Tide3D · http://127.0.0.1:' + server.address().port);
});
