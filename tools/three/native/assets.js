// Native FileLoader shim for packaged resources. Keep web requests on the browser.
import assets from 'tide:assets';
if (globalThis.__tideHost?.native) {
  globalThis.__tideAssets = Object.assign(globalThis.__tideAssets ?? {}, assets);
  globalThis.AbortSignal ??= class {};
  globalThis.Headers ??= class {
    constructor(values) {
      Object.assign(this, values);
    }
  };
  globalThis.Request ??= class {
    constructor(url, options) {
      this.url = url;
      this.signal = options?.signal;
    }
  };
  globalThis.fetch = async (request) => {
    const url = typeof request === 'string' ? request : request.url;
    if (request.signal?.aborted) throw request.signal.reason;
    const bytes = assets[url.replace(/^\.\//, '')];
    if (!(bytes instanceof Uint8Array)) throw new Error('No packaged file for ' + url);
    return { status: 200, url, arrayBuffer: async () => bytes.slice().buffer };
  };
}
