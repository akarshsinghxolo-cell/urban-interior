import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { buildWorkCategoryCatalog } from "../src/lib/rdash/work-category-master";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("contractor status removal", () => {
  test("removes the contractor lifecycle UI and its bid dependency", () => {
    const form = read("src/components/rdash/ContractorFormDialog.tsx");
    const workspace = read("src/components/rdash/modules/PartnerWorkspaceModule.tsx");
    const detail = read("src/components/rdash/modules/PartnerDetailContent.tsx");

    expect(form).not.toContain("ContractorLifecycleStatus");
    expect(form).not.toContain("Identity and lifecycle");
    expect(workspace).toContain('kind === "vendor" && <select aria-label="Filter status"');
    expect(detail).not.toContain('disabled={(model.partner.status');
  });

  test("moves every staircase railing subcategory under Railing Work", () => {
    const catalog = buildWorkCategoryCatalog();
    const railing = catalog.workCategories.find((category) => category.name === "Railing Work");
    expect(catalog.workCategories.some((category) => category.name === "Staircase Railing")).toBe(false);
    expect(catalog.workSubcategories.filter((subcategory) => subcategory.id.startsWith("sr_"))).toHaveLength(5);
    expect(catalog.workSubcategories.filter((subcategory) => subcategory.id.startsWith("sr_")).every((subcategory) => subcategory.category_id === railing?.id)).toBe(true);
  });
});
