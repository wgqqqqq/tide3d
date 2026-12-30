// Swap just the renderer module. QuickJS also supplies its own persistent storage.
export * from '@tide3d/three/webgpu';
if (globalThis.__tideHost?.native) globalThis.localStorage = globalThis.__tideStorage;
