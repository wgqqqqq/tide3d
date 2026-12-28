// Explicit test-only capture of one complete multi-pass frame. The packet
// includes shader sources and geometry. Keep it with the trusted local app.
import { writeFile } from 'node:fs/promises';

export async function installCapture(page) {
  await page.addInitScript(() => {
    window.__recordPass = (proto) => {
      const buffers = new Map(),
        images = new Map(),
        programs = new Map();
      let frame = [];
      for (const name of ['buffer', 'image', 'program', 'draw', 'release']) {
        const key = 'target_' + name,
          call = proto[key];
        proto[key] = function (...a) {
          const ok = call.apply(this, a);
          const id = a[0];
          if (name === 'release') {
            for (const map of [buffers, images, programs]) map.delete(id);
          }
          if (name === 'buffer') buffers.set(id, a[1].slice());
          if (name === 'image') images.set(id, [...a.slice(0, 4), a[4].slice()]);
          if (name === 'program') programs.set(a[2][0], a);
          if (name === 'draw') {
            frame.push([id, a[3], a[4]]);
            if (!id) {
              const complete = frame;
              window.__snapshot = () => {
                const parts = ['TIDEPAS1'];
                const u = (...x) => parts.push(Uint32Array.from(x));
                function array(arr) {
                  u(arr.length);
                  parts.push(arr);
                }
                u(buffers.size);
                for (const [key, b] of buffers) {
                  u(key);
                  array(b);
                }
                u(images.size);
                for (const [key, w, h, flags, b] of images.values()) {
                  u(key, w, h, flags);
                  array(b);
                }
                // Keep only shaders selected by this frame. Disposed targets
                // may have left pipeline variants in the program cache.
                const used = new Set();
                for (const [, cmd] of complete) {
                  let i = 0;
                  while (i < cmd.length) {
                    const p = programs.get(cmd[i]);
                    if (!p) throw Error('Missing captured shader');
                    used.add(p);
                    i += 9 + p[2][3];
                  }
                }
                u(used.size);
                const encoder = new TextEncoder();
                for (const [v, f, p] of used) {
                  array(p);
                  array(encoder.encode(v));
                  array(encoder.encode(f));
                }
                u(complete.length);
                for (const [target, c, d] of complete) {
                  u(target);
                  array(c);
                  array(d);
                }
                return new Blob(parts);
              };
              frame = [];
            }
          }
          return ok;
        };
      }
    };
  });
}

export async function saveCapture(page, file) {
  const size = await page.evaluate(async () => {
    window.__packet = window.__snapshot();
    return window.__packet.size;
  });
  for (let i = 0; i < size; i += 1024 * 1024) {
    const chunk = await page.evaluate(async (start) => {
      const bytes = new Uint8Array(
        await window.__packet.slice(start, start + 1024 * 1024).arrayBuffer(),
      );
      let s = '';
      for (let j = 0; j < bytes.length; j += 16384)
        s += String.fromCharCode(...bytes.subarray(j, j + 16384));
      return btoa(s);
    }, i);
    await writeFile(file, Buffer.from(chunk, 'base64'), { flag: i ? 'a' : 'w' });
  }
  await page.evaluate(() => {
    delete window.__packet;
  });
}
