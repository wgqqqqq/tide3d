// Use a single browser decoder for native RGBA PNG and Chrome captures.
import assert from 'node:assert/strict';

export async function pixels(page, data) {
  assert.equal(data.readUInt32BE(16), 640);
  assert.equal(data.readUInt32BE(20), 400);
  const raw = await page.evaluate(
    async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const bytes = ctx.getImageData(0, 0, image.width, image.height).data;
      let binary = '';
      for (let i = 0; i < bytes.length; i += 16384)
        binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return btoa(binary);
    },
    'data:image/png;base64,' + data.toString('base64'),
  );
  const bytes = Buffer.from(raw, 'base64');
  assert.equal(bytes.length, 640 * 400 * 4);
  return bytes;
}
