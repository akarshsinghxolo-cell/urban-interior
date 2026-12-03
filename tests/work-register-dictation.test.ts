import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
import { describe, expect, test, vi } from "vitest";

async function romanizer() {
  const source = await readFile("public/Task/voice-text.mjs", "utf8");
  return runInNewContext(source.replace("export function", "function") + "\nromanizeHindi");
}

describe("free Work Register dictation", () => {
  test("keeps speech on device and settings in the menu", async () => {
    const client = await readFile("public/Task/app.js", "utf8");
    const local = await readFile("public/Task/voice-local.mjs", "utf8");
    const worker = await readFile("public/Task/voice-worker.js", "utf8");
    expect(client).toContain("new MediaRecorder(stream)");
    expect(client).not.toContain("fetch('/api/transcription'");
    expect(client).toContain("voice: 'Voice input settings'");
    expect(client).toContain("return startVoice();");
    expect(client).toContain('class="voice-popover"');
    expect(client).toContain("localVoice?.cancelDictation()");
    expect(local).toContain("new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000)");
    expect(local).toContain("new Worker('/Task/voice-worker.js'");
    expect(worker).toContain("udgamlabs/Shruti/resolve/");
    expect(worker).toContain("crypto.subtle.digest('SHA-256'");
    expect(worker).not.toMatch(/api\.openai|ai-gateway|method:\s*['"]POST/);
    expect(local).toContain("mode === 'mixed' ? romanizeHindi(data.text) : data.text");
  });

  test("Hinglish converts Hindi to Roman letters without altering English, numbers or names", async () => {
    const romanize = await romanizer();
    expect(romanize("CNC Jali का estimate आज भेजना है")).toBe("CNC Jali kaa estimate aaj bhejnaa hai");
    expect(romanize("कल साइट पर काम शुरू होगा")).toBe("kal site par kaam shuroo hogaa");
    expect(romanize("पेमेंट ₹१५००० है")).toBe("payment ₹15000 hai");
    expect(romanize("कल।")).toBe("kal.");
    expect(romanize("Akarsh Singh, PVC 4mm, invoice #ABC-10")).toBe("Akarsh Singh, PVC 4mm, invoice #ABC-10");
    expect(romanize("कल फिर से चले जाना।")).not.toMatch(/[\u0900-\u097f]/);
  });

  test("Shruti detects mixed speech, respects explicit languages, validates input and frees audio memory", async () => {
    const source = await readFile("public/Task/voice-worker.js", "utf8");
    let pointer = 8;
    const heap = new Uint8Array(1024 * 1024);
    const languages: string[] = [];
    const model = {
      HEAPU8: heap,
      _malloc: vi.fn((bytes: number) => { const value = pointer; pointer += bytes; return value; }),
      _free: vi.fn(),
      _needle_transcribe: vi.fn((_input: number, _count: number, language: number) => {
        languages.push(language ? new TextDecoder().decode(heap.slice(language, language + 2)) : "auto");
        return 20;
      }),
      UTF8ToString: () => JSON.stringify({text: "कल काम होगा"}),
    };
    const messages: Array<{text?: string; error?: string}> = [];
    const self = {onmessage: null as unknown as (event: unknown) => Promise<void>, postMessage: (message: object) => messages.push(message)};
    runInNewContext(source + "\nengine = model;", {self, model, importScripts: vi.fn(), Float32Array, Uint8Array, TextEncoder});
    const audio = new Float32Array(16000);
    await self.onmessage({data: {id: 1, audio, mode: "mixed"}});
    expect(messages.at(-1)?.text).toBe("कल काम होगा");
    await self.onmessage({data: {id: 2, audio, mode: "hi-IN"}});
    expect(messages.at(-1)?.text).toBe("कल काम होगा");
    await self.onmessage({data: {id: 3, audio, mode: "en-IN"}});
    expect(languages).toEqual(["auto", "hi", "en"]);
    expect(model._free).toHaveBeenCalledTimes(model._malloc.mock.calls.length);
    model._needle_transcribe.mockImplementationOnce(() => { throw Error("test failure"); });
    await self.onmessage({data: {id: 4, audio, mode: "mixed"}});
    expect(messages.at(-1)?.error).toContain("Shruti could not run");
    expect(model._free).toHaveBeenCalledTimes(model._malloc.mock.calls.length);
    await self.onmessage({data: {id: 4, audio: new Float32Array(1), mode: "mixed"}});
    expect(messages.at(-1)?.error).toContain("Record between");
    await self.onmessage({data: {id: 5, audio: new Float32Array(16000).fill(NaN), mode: "mixed"}});
    expect(model._needle_transcribe).toHaveBeenCalledTimes(4);
  });

  test("downloads only verified assets, reuses cache and rejects corrupt model bytes", async () => {
    const source = await readFile("public/Task/voice-worker.js", "utf8");
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = Buffer.from(await webcrypto.subtle.digest("SHA-256", bytes)).toString("hex");
    const saved = new Map<string, Response>();
    const cache = {
      match: async (url: string) => saved.get(url)?.clone(),
      put: vi.fn(async (url: string, response: Response) => { saved.set(url, response); }),
      delete: vi.fn(async (url: string) => saved.delete(url)),
    };
    const fetch = vi.fn(async () => new Response(bytes));
    const context = {self: {caches: {open: async () => cache}}, importScripts: vi.fn(), crypto: webcrypto, fetch, Response, Uint8Array};
    const download = runInNewContext(source + "\nverifiedAsset", context);
    expect(new Uint8Array(await download("model", hash, 4))).toEqual(bytes);
    await download("model", hash, 4);
    expect(fetch).toHaveBeenCalledTimes(1);
    saved.set("model", new Response(new Uint8Array([9, 9, 9, 9])));
    await download("model", hash, 4);
    expect(cache.delete).toHaveBeenCalledWith("model");
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(download("corrupt", "0".repeat(64), 4)).rejects.toThrow("integrity");
    await expect(download("oversized", hash, 3)).rejects.toThrow("integrity");
    expect(saved.has("corrupt")).toBe(false);
    expect(saved.has("oversized")).toBe(false);
  });

  test("busy popup prevents double starts but recording still offers Stop", async () => {
    const source = await readFile("public/Task/app.js", "utf8");
    const start = source.indexOf("function voicePopoverMarkup(record)");
    const end = source.indexOf("function panelMarkup(record)", start);
    const panel = {mode: "voice", recordId: "work-1", updateId: "draft", voiceStatus: "Loading", voiceBusy: true};
    const context = {panel, chatPreview: false, voiceCapture: null as null | object,
      escape: (value: string) => value,
      toolButton: (_action: string, label: string) => "<button>" + label + "</button>",
      iconButton: () => "<button>Close</button>"};
    const render = () => runInNewContext(source.slice(start, end) + '\nvoicePopoverMarkup({id:"work-1"})', context);
    expect(render()).not.toContain("Try again");
    context.voiceCapture = {};
    expect(render()).toContain("Stop");
    context.voiceCapture = null;
    panel.voiceBusy = false;
    expect(render()).toContain("Try again");
  });
});
