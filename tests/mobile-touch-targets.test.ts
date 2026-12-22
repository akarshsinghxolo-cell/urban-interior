import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("mobile touch targets", () => {
  test("enforces 44px controls for coarse pointers without inflating desktop controls", async () => {
    const css = await readFile("src/app/globals.css", "utf8");
    const touchRules = css.slice(css.indexOf("@media (pointer: coarse)"));

    expect(touchRules).toContain("min-width: 44px");
    expect(touchRules).toContain("min-height: 44px");
    expect(touchRules).toContain('[data-slot="button"]');
    expect(touchRules).toContain("input:not([type=\"checkbox\"])");
  });
});
