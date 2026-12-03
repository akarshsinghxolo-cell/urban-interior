// Shruti / Cactus browser integration, adapted from Udgam Labs (Apache-2.0).
// See voice-license.txt. Only public model/runtime files are downloaded; audio never leaves this worker.
const ENGINE = 'https://cdn.jsdelivr.net/gh/udgamlabs/shruti@dc06b81e93a368487118324788a3bede23530dfc/examples/browser/needle/';
importScripts(ENGINE + 'needle.js'); /* global createNeedle */
const MODEL = 'https://huggingface.co/udgamlabs/Shruti/resolve/e5d9f8a8c8fa34c11e64fd0b7f6c6f7f96634efe/shruti.cact';
const MODEL_HASH = 'b189e954aaed4a9fd41acbad3ac05e486381e96325b22a4c695b9ea5153d7065';
const WASM_HASH = 'a6f87da3e7a9e83c13982979f115cf0afa4b1a63641e58f31aa87dec8afd13d2';
let engine;
let busy = false;

async function verifiedAsset(url, hash, size, status) {
  let cache;
  try { cache = await self.caches?.open('uc-shruti-v1'); } catch { /* Storage may be disabled. */ }
  const valid = async bytes => bytes.byteLength === size &&
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('') === hash;
  try {
    const hit = await cache?.match(url);
    if (hit) {
      const bytes = await hit.arrayBuffer();
      if (await valid(bytes)) return bytes;
      await cache.delete(url);
    }
  } catch { /* A blocked cache must not prevent a fresh, verified download. */ }
  const response = await fetch(url, {credentials: 'omit'});
  if (!response.ok) throw Error('download');
  const reader = response.body.getReader();
  const parts = [];
  let loaded = 0;
  let lastMb = -1;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    loaded += value.byteLength;
    if (loaded > size) { await reader.cancel(); throw Error('integrity'); }
    parts.push(value);
    const mb = Math.floor(loaded / 1000000);
    if (status && mb !== lastMb) { status('Downloading Shruti… ' + mb + ' of 30 MB. First use only.'); lastMb = mb; }
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  if (!await valid(bytes)) throw Error('integrity');
  try { await cache?.put(url, new Response(bytes)); } catch { /* Quota: use the verified bytes without caching. */ }
  return bytes.buffer;
}

async function loadEngine(status) {
  status('Loading free Shruti Hindi / Hinglish model (about 31 MB, cached on this device)…');
  const [model, wasm] = await Promise.all([
    verifiedAsset(MODEL, MODEL_HASH, 29546527, status),
    verifiedAsset(ENGINE + 'needle.wasm', WASM_HASH, 929785),
  ]);
  const module = await createNeedle({wasmBinary: wasm, print() {}, printErr() {}});
  const pointer = module._malloc(model.byteLength);
  if (!pointer) throw Error('memory');
  try {
    module.HEAPU8.set(new Uint8Array(model), pointer);
    if (module._needle_load(pointer, BigInt(model.byteLength)) < 0 || !(module._needle_models() & 2)) throw Error('model');
  } finally { module._free(pointer); }
  return module;
}

function recognize(audio, mode) {
  const allocations = [];
  const alloc = bytes => {
    const pointer = engine._malloc(bytes);
    if (!pointer) throw Error('memory');
    allocations.push(pointer);
    return pointer;
  };
  try {
    const input = alloc(audio.byteLength);
    engine.HEAPU8.set(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength), input);
    // Mixed speech must be detected, not forced into Hindi-only decoding.
    const language = mode === 'en-IN' ? 'en' : mode === 'hi-IN' ? 'hi' : null;
    const languagePointer = language ? alloc(3) : 0;
    if (language) engine.HEAPU8.set(new TextEncoder().encode(language + '\0'), languagePointer);
    const capacity = Math.max(65536, Math.ceil(audio.length / 16000) * 4096 + 16384);
    const output = alloc(capacity);
    if (engine._needle_transcribe(input, audio.length, languagePointer, 0, 0, output, capacity) < 0) throw Error('transcription');
    const result = JSON.parse(engine.UTF8ToString(output));
    if (typeof result.text !== 'string' || !result.text.trim()) throw Error('empty');
    return result.text.trim();
  } finally { allocations.forEach(pointer => engine._free(pointer)); }
}

self.onmessage = async ({data}) => {
  const {id, audio, mode} = data || {};
  if (busy) { self.postMessage({id, error: 'A recording is already being processed.'}); return; }
  if (!(audio instanceof Float32Array) || audio.length < 16000 || audio.length > 16000 * 61 ||
      !['en-IN', 'hi-IN', 'mixed'].includes(mode) || !audio.every(Number.isFinite)) {
    self.postMessage({id, error: 'Record between 1 and 60 seconds and choose a dictation language.'}); return;
  }
  busy = true;
  const status = message => self.postMessage({id, status: message});
  try {
    engine ||= await loadEngine(status);
    status('Shruti is transcribing on this device…');
    self.postMessage({id, text: recognize(audio, mode)});
  } catch (error) {
    self.postMessage({id, error: error?.message === 'empty'
      ? 'No speech was detected. Please try again.'
      : error?.message === 'integrity' ? 'The voice download was incomplete or damaged. Please try again.'
      : 'Shruti could not run. Check your connection for its first download, close other tabs, then try again.'});
  } finally { busy = false; }
};
