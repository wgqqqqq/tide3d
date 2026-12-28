// QuickJS lacks the web globals used by GLTFLoader.parseAsync even for a
// self-contained GLB. Only the one-shot UTF-8 path for its JSON is needed.
globalThis.TextDecoder ??= class TextDecoder {
  constructor(label = 'utf-8') {
    if (!/^utf-?8$/i.test(label)) throw new RangeError('Only UTF-8 is supported');
  }
  decode(input = new Uint8Array()) {
    const bytes = ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : new Uint8Array(input);
    // Non-ASCII bytes and literal '%' are decoded together. Invalid UTF-8
    // rejects the parse rather than silently changing mesh or track names.
    let text = '';
    for (const b of bytes)
      text += b < 128 && b !== 37 ? String.fromCharCode(b) : '%' + b.toString(16);
    return decodeURIComponent(text).replace(/^\uFEFF/, '');
  }
};

// FileLoader constructs a controller even when every buffer lives inside the
// GLB. No HTTP transport, cancellation events or signal composition are needed.
globalThis.AbortController ??= class AbortController {
  signal = { aborted: false };
  abort(reason = new Error('Aborted')) {
    if (!this.signal.aborted) Object.assign(this.signal, { aborted: true, reason });
  }
};

// Forgiving base64 decoding for embedded binary data. Return a binary string,
// not UTF-8. Preserve the browser implementation where one is available.
globalThis.atob ??= function atob(value) {
  let input = String(value).replace(/[\t\n\f\r ]/g, '');
  if (input.length % 4 === 0) input = input.replace(/={1,2}$/, '');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  if (input.length % 4 === 1 || /[^a-zA-Z0-9+/]/.test(input)) {
    const error = new Error('Invalid base64 input');
    error.name = 'InvalidCharacterError';
    throw error;
  }
  let bits = 0,
    n = 0,
    out = '';
  for (let i = 0; i < input.length; i++) {
    bits = (bits << 6) | alphabet.indexOf(input[i]);
    n += 6;
    if (n >= 8) {
      n -= 8;
      out += String.fromCharCode((bits >>> n) & 255);
    }
  }
  return out;
};
