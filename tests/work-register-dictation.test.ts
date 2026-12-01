import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("Work Register voice dictation", () => {
  test("records in the browser and transcribes through an authenticated server route", async () => {
    const client = await readFile("public/Task/app.js", "utf8");
    const route = await readFile("src/app/api/transcription/route.ts", "utf8");

    expect(client).toContain("new MediaRecorder(stream)");
    expect(client).toContain("fetch('/api/transcription'");
    expect(client).toContain("form.append('mode', voiceMode)");
    expect(client).toContain("voice: 'Voice input settings'");
    expect(client).toContain("Tap the microphone beside any update to start recording immediately");
    expect(client).toContain("if (action === 'voice') {");
    expect(client).toContain("return startVoice();");
    expect(client).toContain('class="voice-popover"');
    expect(client).toContain("Voice service could not be reached. Check your connection and try again.");
    expect(client).not.toContain("function voicePanel()");
    expect(client).not.toContain("toolButton('demo-voice'");
    expect(client).not.toContain("SpeechRecognition");
    expect(route).toContain("requireSession(request)");
    expect(route).toContain('"openai/gpt-transcribe"');
    expect(route).toContain('from "@ai-sdk/gateway"');
    expect(route).toContain('from "ai"');
    expect(route).toContain("gateway.transcriptionModel");
    expect(route).toContain("await transcribe");
    expect(route).toContain("MAX_AUDIO_BYTES");
    expect(route).toContain("Hindi ko sirf Roman Latin letters mein likho");
    expect(route).toContain("providerOptions");
  });
});

