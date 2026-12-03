import { NextRequest, NextResponse } from "next/server";
import { gateway, GatewayError } from "@ai-sdk/gateway";
import { APICallError, transcribe } from "ai";

import { requireSession } from "@/lib/rdash/server/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const TRANSCRIPTION_PROMPTS = {
  mixed: "Yeh Urban Castle work update hai. Hindi aur English dono ho sakte hain. Hindi ko sirf Roman Latin letters mein likho; Devanagari bilkul mat likho. English words ko English mein hi rakho. Udaharan: kal phir se chale jana; dot aakar mein wood use ho raha hai; estimate bhejna hai. Technical terms: CNC Jali, MS Pipe, PVC, estimate, dispatch, payment.",
  "hi-IN": "Yeh Hindi work update hai. Hindi ko saaf Devanagari lipi mein likho. Technical names, numbers aur English product terms ko jaisa bola gaya hai waisa rakho.",
  "en-IN": "This is an Indian English work update. Preserve names, numbers, acronyms, and construction terms exactly as spoken.",
} as const;

export async function POST(request: NextRequest) {
  try {
    await requireSession(request);
    const form = await request.formData();
    const audio = form.get("audio");
    const modeValue = form.get("mode");
    const mode = typeof modeValue === "string" && modeValue in TRANSCRIPTION_PROMPTS
      ? modeValue as keyof typeof TRANSCRIPTION_PROMPTS
      : "mixed";

    if (!(audio instanceof File) || audio.size === 0 || !audio.type.startsWith("audio/")) {
      return NextResponse.json({ error: "A valid audio recording is required." }, { status: 400 });
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: "The recording is too large. Keep dictation under 60 seconds." }, { status: 413 });
    }

    const result = await transcribe({
      model: gateway.transcriptionModel("openai/gpt-transcribe"),
      audio: new Uint8Array(await audio.arrayBuffer()),
      providerOptions: {
        openai: { prompt: TRANSCRIPTION_PROMPTS[mode] },
      },
    });
    const text = result.text.trim();
    if (!text) {
      return NextResponse.json({ error: "No speech was detected. Please try again." }, { status: 422 });
    }
    return NextResponse.json({ text });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") {
      return NextResponse.json(
        { error: "Your session expired. Sign in again to use voice input.", retryable: false },
        { status: 401 },
      );
    }
    const gatewayError = GatewayError.isInstance(error) ? error : undefined;
    let code = gatewayError?.type ?? "transcription_failed";
    if (APICallError.isInstance(gatewayError?.cause)) {
      try {
        const body = JSON.parse(gatewayError.cause.responseBody ?? "{}");
        if (typeof body?.error?.type === "string") code = body.error.type;
      } catch {
        // Keep the SDK error type when the provider did not return JSON.
      }
    }
    // SDK errors contain the recording in requestBodyValues; never log them whole.
    console.error("Voice transcription failed", { code, status: gatewayError?.statusCode });
    if (code === "customer_verification_required") {
      return NextResponse.json(
        {
          error: "Voice input is not activated. The workspace owner must add a payment method in Vercel AI Gateway.",
          code,
          retryable: false,
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "Voice transcription failed. Please try again." },
      { status: 502 },
    );
  }
}
