import { NextRequest, NextResponse } from "next/server";

import { requireSession } from "@/lib/rdash/server/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const TRANSCRIPTION_URL = "https://ai-gateway.vercel.sh/v4/ai/transcription-model";

export async function POST(request: NextRequest) {
  try {
    await requireSession(request);
    const form = await request.formData();
    const audio = form.get("audio");

    if (!(audio instanceof File) || audio.size === 0 || !audio.type.startsWith("audio/")) {
      return NextResponse.json({ error: "A valid audio recording is required." }, { status: 400 });
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: "The recording is too large. Keep dictation under 60 seconds." }, { status: 413 });
    }

    const token = process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN;
    if (!token) {
      return NextResponse.json({ error: "Voice transcription is not configured." }, { status: 503 });
    }

    const response = await fetch(TRANSCRIPTION_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "ai-gateway-protocol-version": "0.0.1",
        "ai-transcription-model-specification-version": "4",
        "ai-model-id": "openai/gpt-transcribe",
      },
      body: JSON.stringify({
        audio: Buffer.from(await audio.arrayBuffer()).toString("base64"),
        mediaType: audio.type,
      }),
    });

    if (!response.ok) {
      console.error("AI Gateway transcription failed", response.status);
      return NextResponse.json({ error: "Voice transcription failed. Please try again." }, { status: 502 });
    }

    const result = await response.json() as { text?: unknown };
    const text = typeof result.text === "string" ? result.text.trim() : "";
    if (!text) {
      return NextResponse.json({ error: "No speech was detected. Please try again." }, { status: 422 });
    }
    return NextResponse.json({ text });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice transcription failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

