import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("sign-in copy", () => {
    it("uses plain work-account language and keeps diagnostics off the login screen", async () => {
        const source = await readFile("src/app/signin/page.tsx", "utf8");

        expect(source).toContain("Use your approved work account.");
        expect(source).not.toMatch(/Supabase Auth|canonical Staff|Configuration health|FK rules|Next\.js 16/);
        expect(source).not.toContain('fetch("/api/health/config")');
    });
});
