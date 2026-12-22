import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("daily work information hierarchy", () => {
    it("keeps priorities visible and secondary information on demand", async () => {
        const source = await readFile("src/components/rdash/modules/DailyWork.tsx", "utf8");

        expect(source.indexOf("<TodaysPrioritiesBanner")).toBeLessThan(source.indexOf("Insights and reports"));
        expect(source).toContain("showBusinessInsights");
        expect(source).toContain("More daily records");
        expect(source).toContain('title="Blocked work"');
        expect(source).toContain("collapsible defaultCollapsed");
    });
});
