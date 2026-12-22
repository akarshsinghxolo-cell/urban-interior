import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("detail panel module boundaries", () => {
    it("keeps partner finance views outside the detail-panel shell", async () => {
        const shell = await readFile(`${root}/src/components/rdash/DetailPanel.tsx`, "utf8");
        const partnerViews = await readFile(`${root}/src/components/rdash/detail-panel/PartnerFinanceOverviews.tsx`, "utf8");

        expect(shell).toContain('from "./detail-panel/PartnerFinanceOverviews"');
        expect(shell).not.toContain("function ContractorBillEntityOverview");
        expect(partnerViews).toContain("export function ContractorBillEntityOverview");
    });

    it("keeps shared detail-panel controls in their own module", async () => {
        const shell = await readFile(`${root}/src/components/rdash/DetailPanel.tsx`, "utf8");
        const primitives = await readFile(`${root}/src/components/rdash/detail-panel/DetailPanelPrimitives.tsx`, "utf8");

        expect(shell.split(/\r?\n/).length).toBeLessThan(2_900);
        expect(shell).not.toContain("function LinkedRow");
        expect(primitives).toContain("export function LinkedRow");
    });
});
