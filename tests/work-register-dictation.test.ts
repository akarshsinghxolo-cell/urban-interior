import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("Work Register voice dictation", () => {
  test("records in the browser and transcribes through an authenticated server route", async () => {
    const client = await readFile("public/Task/app.js", "utf8");
    const route = await readFile("src/app/api/transcription/route.ts", "utf8");

    expect(client).toContain("new MediaRecorder(stream)");
    expect(client).toContain("fetch('/api/transcription'");
    expect(client).toContain("form.append('mode', voiceMode)");
    expect(client).not.toContain("SpeechRecognition");
    expect(route).toContain("requireSession(request)");
    expect(route).toContain('"openai/gpt-transcribe"');
    expect(route).toContain("process.env.VERCEL_OIDC_TOKEN");
    expect(route).toContain("MAX_AUDIO_BYTES");
    expect(route).toContain("Hindi ko sirf Roman Latin letters mein likho");
    expect(route).toContain("providerOptions");
  });
});
