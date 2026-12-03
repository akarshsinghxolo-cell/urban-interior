import { afterEach, expect, test, vi } from "vitest";
import { POST } from "../src/app/api/transcription/route";

afterEach(() => vi.restoreAllMocks());

test("cached clients cannot make billable speech calls", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not call a provider"));
  const response = await POST();
  expect(response.status).toBe(410);
  expect(await response.json()).toMatchObject({code: "local_dictation_required", retryable: false});
  expect(fetch).not.toHaveBeenCalled();
});
