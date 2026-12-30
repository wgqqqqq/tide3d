// Parse the embedded data with the same pinned Three classes as the game.
import { DataTexture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const host = globalThis.__tideHost;

// Replace only r188's Blob / object URL step. Its texture cache, glTF sampler,
// color space, transform, material and skeleton code stay in charge.
export function embeddedResources(parser) {
  const { buffers = [], images = [], bufferViews = [] } = parser.json;
  if ([...buffers, ...images].some(({ uri }) => uri != null && !/^data:/i.test(uri)))
    throw Error('TIDE_GLB_EXTERNAL: embed all resources in the GLB');
  const plugin = { name: 'TideEmbeddedResources' };
  if (!host.native) return plugin;
  if (buffers.some(({ uri }) => uri != null))
    throw Error('TIDE_GLB_NATIVE: use a binary GLB buffer');
  if (!images.length) return plugin;
  for (const { mimeType, bufferView, uri } of images) {
    if (
      uri != null ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ||
      !Number.isInteger(bufferView) ||
      !bufferViews[bufferView] ||
      !host.decodeGLBImage
    )
      throw Error('TIDE_GLB_NATIVE: expected an embedded PNG, JPEG or WebP buffer view');
  }
  let remaining = 256 * 1024 * 1024;
  const decoded = new Map();
  let failure;
  parser.loadImageSource = async (index) => {
    try {
      const { bufferView, mimeType } = images[index];
      let pending = decoded.get(index);
      if (!pending) {
        pending = parser.getDependency('bufferView', bufferView).then((view) => {
          if (view.byteLength !== bufferViews[bufferView].byteLength)
            throw Error('invalid image byte range');
          const rgba = host.decodeGLBImage(new Uint8Array(view), mimeType, remaining);
          remaining -= rgba.data.byteLength;
          return rgba;
        });
        decoded.set(index, pending);
      }
      const { data, width, height } = await pending;
      const texture = new DataTexture(data, width, height);
      texture.userData.mimeType = mimeType;
      texture.needsUpdate = true;
      return texture;
    } catch (cause) {
      // GLTFLoader otherwise converts a failed image into a null map.
      failure ??= Error('TIDE_GLB_IMAGE: image ' + index + ' ' + cause);
      throw failure;
    }
  };
  plugin.afterRoot = () => {
    if (failure) throw failure;
  };
  return plugin;
}

export function parseGLB(data) {
  const loader = new GLTFLoader();
  loader.register(embeddedResources);
  const model = loader.parseAsync(data, '');
  host?.trackModel?.(model);
  return model;
}
