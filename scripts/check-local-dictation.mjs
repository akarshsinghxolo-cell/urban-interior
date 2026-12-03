// Opt-in real-model browser check: node scripts/check-local-dictation.mjs (downloads ~31 MB).
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';

const config = JSON.parse(await readFile('vercel.json', 'utf8'));
const policy = config.headers.find(entry => entry.source === '/Task').headers.find(header => header.key === 'Content-Security-Policy').value;
const uiOnly = process.argv.includes('--ui-only');
// Public MUCS test clips, never a user's recording; no fixture download in the fast UI check.
const hinglishFixtures = [];
if (!uiOnly) {
  const response = await fetch('https://datasets-server.huggingface.co/rows?dataset=dianavdavidson%2FMUCS-Hinglish&config=default&split=test&offset=0&length=3');
  if (!response.ok) throw Error('Could not load public Hinglish test references');
  for (const {row} of (await response.json()).rows) {
    const audio = await fetch(row.audio[0].src);
    if (!audio.ok) throw Error('Could not download public Hinglish test audio');
    hinglishFixtures.push({reference: row.transcript, bytes: Buffer.from(await audio.arrayBuffer())});
  }
}
let state = {version: 0, records: [], audit: [], recoveries: []};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (/^\/qa-audio\/\d+$/.test(path)) {
    const fixture = hinglishFixtures[Number(path.split('/').at(-1))];
    if (!fixture) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', 'audio/wav');
    return res.end(fixture.bytes);
  }
  if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (path === '/api/auth/session') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({user: {id: 'qa', name: 'QA', role: 'Owner'}}));
  }
  if (path === '/api/work-register') {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      state = JSON.parse(body).state;
    }
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({actor: {id: 'qa', name: 'QA', role: 'Owner'}, state}));
  }
  const file = path === '/Task' ? 'index.html' : path.startsWith('/Task/') ? path.slice(6) : null;
  if (!file || file.includes('..')) { res.writeHead(404); return res.end(); }
  try {
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('Content-Type', extname(file) === '.html' ? 'text/html' : 'application/javascript');
    res.end(await readFile(resolve('public/Task', file)));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(3117, '127.0.0.1', resolve));
const context = await chromium.launchPersistentContext(resolve('test-results/free-voice-browser'), {headless: true, viewport: {width: 390, height: 844}});
try {
  const page = await context.newPage();
  if (uiOnly) await page.route('**/Task/voice-worker.js', route => route.fulfill({contentType: 'application/javascript', body: 'self.onmessage = ({data}) => self.postMessage({id: data.id, text: "ask not what your country can do"})'}));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => console.error('CSP:', event.violatedDirective, event.blockedURI));
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('error', event => console.error('Worker error:', event.message, event.filename));
      }
    };
  });
  const errors = [];
  const outgoing = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') console.info('Browser:', message.text().slice(0, 400)); });
  page.on('request', request => {
    outgoing.push({url: request.url(), method: request.method()});
  });
  page.on('requestfailed', request => console.info('Download failed:', request.url().split('?')[0], request.failure()?.errorText));
  await page.exposeFunction('voiceProgress', message => console.info(message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/Task?embedded=1');
  await page.getByRole('status').filter({hasText: /^Saved$/}).waitFor();
  outgoing.length = 0;
  const result = await page.evaluate(async uiOnly => {
    const voice = await import('/Task/voice-local.mjs');
    let blob;
    if (uiOnly) {
      const buffer = new ArrayBuffer(44 + 16000 * 12 * 2);
      const view = new DataView(buffer);
      const string = (offset, text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
      string(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); string(8, 'WAVEfmt ');
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      string(36, 'data'); view.setUint32(40, buffer.byteLength - 44, true);
      for (let i = 44; i < buffer.byteLength; i += 2) view.setInt16(i, Math.sin(i * 0.08) * 4000, true);
      blob = new Blob([buffer], {type: 'audio/wav'});
    }
    for (let attempt = 0; !blob && attempt < 3; attempt++) {
      try {
        const response = await fetch('https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav?download=true');
        if (!response.ok) throw Error('Public fixture download failed: ' + response.status);
        blob = await response.blob();
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    window.qaVoiceBlob = blob;
    const started = performance.now();
    const text = await voice.transcribeRecording(blob, 'en-IN', window.voiceProgress);
    return {text, seconds: (performance.now() - started) / 1000};
  }, uiOnly);
  console.info(uiOnly ? 'UI fixture result:' : 'Real model result:', result);
  assert.match(result.text, /ask not what your country/i);
  for (let i = 0; i < hinglishFixtures.length; i++) {
    const result = await page.evaluate(async index => {
      const voice = await import('/Task/voice-local.mjs');
      const blob = await (await fetch('/qa-audio/' + index)).blob();
      const hindi = await voice.transcribeRecording(blob, 'hi-IN', window.voiceProgress);
      const mixed = await voice.transcribeRecording(blob, 'mixed', window.voiceProgress);
      return {hindi, mixed};
    }, i);
    console.info('Hinglish sample', i, {reference: hinglishFixtures[i].reference, ...result});
    assert.match(result.hindi, /[\u0900-\u097f]/);
    assert.doesNotMatch(result.mixed, /[\u0900-\u097f]/);
    assert.ok(result.mixed.split(/\s+/).length > 5);
  }
  // Reuse the cached model without external network access.
  await page.route('https://**/*', route => route.abort());
  const offline = await page.evaluate(async () => (await import('/Task/voice-local.mjs')).transcribeRecording(window.qaVoiceBlob, 'en-IN', () => {}));
  assert.match(offline, /ask not what your country/i);
  // Feed real audio through MediaRecorder and the actual mic popup, not just the helper.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      await context.resume();
      const decoded = await context.decodeAudioData(await window.qaVoiceBlob.arrayBuffer());
      const source = context.createBufferSource();
      source.buffer = decoded;
      const output = context.createMediaStreamDestination();
      source.connect(output);
      source.start();
      setTimeout(() => context.close(), 15000);
      return output.stream;
    };
  });
  await page.getByRole('button', {name: 'Menu', exact: false}).click();
  await page.getByRole('button', {name: 'Voice input settings', exact: true}).click();
  await page.locator('.voice-language').selectOption('en-IN');
  await page.getByRole('button', {name: 'Add New Work', exact: true}).click();
  await page.getByRole('button', {name: 'Voice input for first update', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Listening'}).waitFor();
  await new Promise(resolve => setTimeout(resolve, 12000));
  await page.getByRole('button', {name: 'Stop', exact: true}).click();
  await page.waitForFunction(() => document.querySelector('[name="update"]').value.toLowerCase().includes('country'), null, {timeout: 180000});
  assert.equal(await page.locator('.voice-popover').count(), 0);
  const draft = await page.locator('[name="update"]').inputValue();
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); }; });
  await page.getByRole('button', {name: 'Voice input for first update', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Check the browser permission'}).waitFor();
  assert.equal(await page.getByRole('button', {name: 'Try again', exact: true}).count(), 1);
  await page.getByRole('button', {name: 'Close voice popup', exact: true}).click();
  assert.equal(await page.locator('[name="update"]').inputValue(), draft);
  const overflow = await page.evaluate(() => [...document.querySelectorAll('*')].filter(element => element.getBoundingClientRect().right > innerWidth + 1).map(element => ({tag: element.tagName, class: element.className})).slice(0, 10));
  console.info('Mobile overflow:', overflow);
  await page.screenshot({path: 'test-results/free-voice-mobile.png', fullPage: true});
  assert.deepEqual(overflow, []);
  assert.deepEqual(errors, []);
  assert.equal(outgoing.some(request => request.method === 'POST'), false, 'No recordings or work may be sent during dictation');
  assert.equal(outgoing.some(request => /ai-gateway|api\/transcription|api\.openai/.test(request.url)), false);
  console.info('PASS:', uiOnly ? 'UI fixture' : 'real transcription', 'cached repeat, mic → Stop → editable draft, mobile width, no speech upload.');
} finally {
  await context.close();
  await new Promise(resolve => server.close(resolve));
}
