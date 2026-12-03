import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("shared Urban Castle Work Register", () => {
  test("syncs authenticated workspace state instead of keeping an embedded browser-only copy", async () => {
    const client = await readFile("public/Task/app.js", "utf8");
    const page = await readFile("public/Task/index.html", "utf8");
    const registerModule = await readFile("src/components/rdash/modules/WorkRegisterModule.tsx", "utf8");
    const route = await readFile("src/app/api/work-register/route.ts", "utf8");
    const migration = await readFile(
      "supabase/migrations/20261130154852_add_shared_work_register_state.sql",
      "utf8",
    );

    expect(client).toContain("fetch('/api/work-register'");
    expect(client).toContain("sendEmbeddedOperation(operation)");
    expect(client).toContain("shared=await pullEmbedded()");
    expect(client).not.toContain("Saved in this browser");
    expect(page.indexOf('class="add-button')).toBeLessThan(page.indexOf('class="records"'));
    expect(page).toContain('data-action="attachments"');
    expect(page).toContain('data-action="reminder"');
    expect(page).toContain('data-action="voice"');
    expect(client).toContain("root.classList.add('embedded-layout')");
    expect(page).toContain("#work-register-complete.embedded-layout .register { border: 0");
    expect(page).toContain("body.work-register-embedded { overflow: hidden; }");
    expect(registerModule).toContain("new ResizeObserver(fitFrameToRegister)");
    expect(registerModule).toContain('getElementById("work-register-complete")');
    expect(registerModule).toContain('scrolling="no"');
    expect(client).toContain("recordForId(target.recordId)");
    expect(route).toContain("requireSession(request)");
    expect(route).toContain('from("uc_work_register_state")');
    expect(route).toContain('.eq("revision", expectedVersion)');
    expect(migration).toContain("enable row level security");
    expect(migration).toContain("revoke all on table public.uc_work_register_state from anon, authenticated");
  });

  test("allows the embedded register to call same-origin APIs", async () => {
    const config = JSON.parse(await readFile("vercel.json", "utf8"));
    const policies = config.headers
      .filter((entry: { source: string }) => entry.source.startsWith("/Task"))
      .flatMap((entry: { headers: Array<{ key: string; value: string }> }) => entry.headers)
      .filter((header: { key: string }) => header.key === "Content-Security-Policy")
      .map((header: { value: string }) => header.value);

    expect(policies).toHaveLength(2);
    expect(policies.every((policy: string) => policy.includes("connect-src 'self'"))).toBe(true);
    expect(policies.every((policy: string) => !policy.includes("connect-src 'none'"))).toBe(true);
    expect(policies.every((policy: string) => policy.includes("worker-src 'self';"))).toBe(true);
    expect(policies.every((policy: string) => policy.includes("https://cdn.jsdelivr.net/gh/udgamlabs/shruti@dc06b81e93a368487118324788a3bede23530dfc/examples/browser/needle/"))).toBe(true);
    expect(policies.every((policy: string) => policy.includes("'wasm-unsafe-eval'") && !policy.includes("'unsafe-eval'"))).toBe(true);
  });
});
