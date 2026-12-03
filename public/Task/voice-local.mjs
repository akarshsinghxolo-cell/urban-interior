import { romanizeHindi } from './voice-text.mjs';

let worker;
let active;
let requestId = 0;
let idleTimer;

function releaseWorker() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
}

export function cancelDictation() {
  requestId++;
  if (active) {
    active.reject(new DOMException('Dictation cancelled', 'AbortError'));
    active = null;
    releaseWorker();
  }
}

export async function transcribeRecording(blob, mode, onStatus) {
  cancelDictation();
  clearTimeout(idleTimer);
  const id = ++requestId;
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Context || !globalThis.OfflineAudioContext || !globalThis.Worker) {
    throw Error('Free on-device dictation needs a recent Chrome, Edge, Firefox or Safari browser.');
  }
  onStatus('Preparing recording on this device…');
  let rejectDecode;
  const cancelled = new Promise((_, reject) => { rejectDecode = reject; });
  active = {reject: rejectDecode};
  let context;
  let audio;
  try {
    context = new Context();
    const decoded = await Promise.race([blob.arrayBuffer().then(buffer => context.decodeAudioData(buffer)), cancelled]);
    if (decoded.duration < 1 || decoded.duration > 61) throw Error('Record between 1 and 60 seconds, then try again.');
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const resampled = await Promise.race([offline.startRendering(), cancelled]);
    audio = resampled.getChannelData(0);
    let energy = 0;
    for (const sample of audio) energy += sample * sample;
    if (Math.sqrt(energy / audio.length) < 0.001) throw Error('No audible speech was recorded. Move closer to the microphone and try again.');
  } finally {
    await context?.close().catch(() => {});
    if (requestId === id) active = null;
  }
  if (requestId !== id) throw new DOMException('Dictation cancelled', 'AbortError');
  return new Promise((resolve, reject) => {
    let timeout;
    let settled = false;
    const finish = (error, text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      active = null;
      if (error) { releaseWorker(); reject(error); }
      else {
        worker.onmessage = null;
        worker.onerror = null;
        idleTimer = setTimeout(releaseWorker, 180000);
        resolve(text);
      }
    };
    active = {reject: error => finish(error)};
    try {
      worker ||= new Worker('/Task/voice-worker.js');
      worker.onmessage = ({data}) => {
        if (data.id !== id) return;
        if (data.status) onStatus(data.status);
        else if (data.error) finish(Error(data.error));
        else if (typeof data.text === 'string') finish(null, mode === 'mixed' ? romanizeHindi(data.text) : data.text);
      };
      worker.onerror = () => finish(Error('The free voice download was blocked. Check your connection or content blocker, then try again.'));
      timeout = setTimeout(() => finish(Error('This device took too long. Try a shorter recording and keep this page open.')), 300000);
      worker.postMessage({id, audio, mode}, [audio.buffer]);
    } catch (error) { finish(error); }
  });
}
