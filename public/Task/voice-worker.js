import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
import { romanizeHindi } from './voice-text.mjs';

// Pinned public weights; all inference stays in this worker, with no speech API or paid fallback.
env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
env.backends.onnx.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/';
let transcriber;
let busy = false;

self.onmessage = async ({data}) => {
  if (busy) return;
  const {id, audio, mode} = data;
  if (!(audio instanceof Float32Array) || audio.length < 16000 || audio.length > 16000 * 61) {
    self.postMessage({id, error: 'Record between 1 and 60 seconds, then try again.'});
    return;
  }
  busy = true;
  try {
    const files = new Map();
    let lastProgress = '';
    const status = message => self.postMessage({id, status: message});
    if (!transcriber) status('Downloading free voice model (about 100 MB, cached on this device)…');
    transcriber ??= await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', {
      revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
      device: 'wasm', dtype: 'q8',
      progress_callback: progress => {
        if (progress.status !== 'progress') return;
        files.set(progress.file, progress.loaded || 0);
        const mb = Math.round([...files.values()].reduce((sum, value) => sum + value, 0) / 1000000);
        const message = 'Loading free voice model… ' + mb + ' MB. First use takes longer.';
        if (message !== lastProgress) { lastProgress = message; status(message); }
      },
    });
    status('Transcribing on this device… Keep this page open.');
    const result = await transcriber(audio, {
      task: 'transcribe', language: mode === 'en-IN' ? 'english' : 'hindi',
      chunk_length_s: 20, stride_length_s: 3, max_new_tokens: 224,
    });
    const text = result.text.trim();
    if (!text) throw Error('empty');
    self.postMessage({id, text: mode === 'mixed' ? romanizeHindi(text) : text});
  } catch (error) {
    self.postMessage({id, error: error?.message === 'empty'
      ? 'No speech was detected. Please try again.'
      : 'The free voice model could not run. Check your connection for its first download, close other tabs, then try again.'});
  } finally {
    busy = false;
  }
};
