import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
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
    expect(worker).toContain("device: 'wasm', dtype: 'q8'");
    expect(worker).not.toMatch(/api\.openai|ai-gateway|fetch\(/);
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

  test("worker uses multilingual transcription and only romanizes Hinglish", async () => {
    const source = (await readFile("public/Task/voice-worker.js", "utf8")).replace(/^import .*;\n/gm, "");
    const recognize = vi.fn().mockResolvedValue({text: "कल काम होगा"});
    const pipeline = vi.fn().mockResolvedValue(recognize);
    const messages: Array<{text?: string; error?: string}> = [];
    const self = {onmessage: null as unknown as (event: unknown) => Promise<void>, postMessage: (message: object) => messages.push(message)};
    runInNewContext(source, {self, pipeline, Float32Array, env: {backends: {onnx: {wasm: {}}}}, romanizeHindi: await romanizer()});
    const audio = new Float32Array(16000);
    await self.onmessage({data: {id: 1, audio, mode: "mixed"}});
    expect(messages.at(-1)?.text).toBe("kal kaam hogaa");
    expect(pipeline).toHaveBeenCalledWith("automatic-speech-recognition", "onnx-community/whisper-base", expect.objectContaining({device: "wasm", dtype: "q8", revision: expect.stringMatching(/^[0-9a-f]{40}$/)}));
    await self.onmessage({data: {id: 2, audio, mode: "hi-IN"}});
    expect(messages.at(-1)?.text).toBe("कल काम होगा");
    await self.onmessage({data: {id: 3, audio, mode: "en-IN"}});
    expect(recognize).toHaveBeenLastCalledWith(audio, expect.objectContaining({language: "english", task: "transcribe"}));
    expect(pipeline).toHaveBeenCalledTimes(1);
    await self.onmessage({data: {id: 4, audio: new Float32Array(1), mode: "mixed"}});
    expect(messages.at(-1)?.error).toContain("Record between");
    expect(recognize).toHaveBeenCalledTimes(3);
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
