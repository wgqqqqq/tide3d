// Parse the embedded data with the same pinned Three classes as the game.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const host = globalThis.__tideHost;
if (host) {
  host.parseGLB = (data) => {
    const loader = new GLTFLoader();
    loader.register(({ json }) => {
      // GLTFLoader otherwise starts external requests or silently drops an
      // image when a native host has no browser object-URL / Blob pipeline.
      const { buffers = [], images = [] } = json;
      if ([...buffers, ...images].some(({ uri }) => uri != null && !/^data:/i.test(uri)))
        throw Error('TIDE_GLB_EXTERNAL: embed all resources in the GLB');
      if (host.native && (images.length || buffers.some(({ uri }) => uri != null)))
        throw Error('TIDE_GLB_NATIVE: use a binary buffer and materials without image textures');
      return { name: 'TideEmbeddedResources' };
    });
    return loader.parseAsync(data, '');
  };
}
