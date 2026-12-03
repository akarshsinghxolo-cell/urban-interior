import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import { APICallError } from "ai";
import { GatewayInternalServerError } from "@ai-sdk/gateway";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), transcribe: vi.fn() }));
vi.mock("@/lib/rdash/server/auth", () => ({ requireSession: mocks.session }));
vi.mock("ai", async (original) => ({
  ...await original<typeof import("ai")>(),
  transcribe: mocks.transcribe,
}));
import { POST } from "../src/app/api/transcription/route";

function request() {
  const form = new FormData();
  form.append("audio", new File(["test recording"], "test.webm", { type: "audio/webm" }));
  form.append("mode", "mixed");
  return new NextRequest("https://urban-castle.vercel.app/api/transcription", { method: "POST", body: form });
}

describe("voice transcription responses", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ role: "Owner" });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test("explains billing activation and does not log the recording", async () => {
    mocks.transcribe.mockRejectedValue(new GatewayInternalServerError({
      message: "Add a credit card to use free AI Gateway credit.",
      statusCode: 403,
      cause: new APICallError({
        message: "customer_verification_required",
        url: "https://ai-gateway.vercel.sh/v4/ai/transcription-model",
        statusCode: 403,
        requestBodyValues: { audio: "private-audio-must-not-be-logged" },
        responseBody: JSON.stringify({ error: { type: "customer_verification_required" } }),
      }),
    }));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      code: "customer_verification_required",
      error: expect.stringContaining("add a payment method"),
      retryable: false,
    });
    expect(console.error).toHaveBeenCalledWith("Voice transcription failed", {
      code: "customer_verification_required", status: 403,
    });
  });

  test("returns the transcript when the provider succeeds", async () => {
    mocks.transcribe.mockResolvedValue({ text: "  Kal estimate bhejna hai.  " });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Kal estimate bhejna hai." });
  });

  test("does not send audio when the app session has expired", async () => {
    mocks.session.mockRejectedValue(new Error("UNAUTHORIZED"));
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ retryable: false });
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  test("keeps temporary provider failures retryable without exposing details", async () => {
    mocks.transcribe.mockRejectedValue(new Error("private provider diagnostics"));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Voice transcription failed. Please try again." });
  });

  test("the small popup only offers retry for recoverable failures", async () => {
    const source = await readFile("public/Task/app.js", "utf8");
    const start = source.indexOf("function voicePopoverMarkup(record)");
    const end = source.indexOf("function panelMarkup(record)", start);
    const panel = { mode: "voice", recordId: "work-1", updateId: "draft", voiceStatus: "Billing setup required", voiceRetryable: false };
    const context = {
      panel, chatPreview: false, voiceCapture: null,
      escape: (value: string) => value,
      toolButton: () => "<button>Try again</button>",
      iconButton: () => "<button>Close</button>",
    };
    const render = () => runInNewContext(source.slice(start, end) + '\nvoicePopoverMarkup({id:"work-1"})', context);
    expect(render()).toContain("Billing setup required");
    expect(render()).not.toContain("Try again");
    panel.voiceRetryable = true;
    expect(render()).toContain("Try again");
  });
});
