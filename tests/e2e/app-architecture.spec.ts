import { expect, test } from "@playwright/test";
import { COLLECTION_TO_TABLE, isSharedCollection } from "../../src/lib/rdash/shared-domain-storage";

test("customer hierarchy, quoted/accepted gap, scope linking and mobile navigation", async ({ page, request }, testInfo) => {
  const diagnostics: string[] = [];
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) diagnostics.push(`navigate ${frame.url()}`); });
  page.on("response", (response) => { if (new URL(response.url()).pathname.startsWith("/api/")) diagnostics.push(`${response.status()} ${response.url()}`); });
  page.on("pageerror", (error) => diagnostics.push(error.message));
  const id = `architecture-${Date.now()}`, now = new Date().toISOString();
  const insert = async (collection: string, data: Record<string, unknown>) => {
    const response = await request.post(`http://127.0.0.1:3210/rest/v1/${COLLECTION_TO_TABLE[collection]}`, { data: {
      ...(isSharedCollection(collection) ? { collection } : {}), id: data.id, workspace_id: "default", revision: 1, updated_at: now, data,
    } });
    expect(response.ok()).toBe(true);
  };
  await insert("customers", { id, name: "QA Architecture Customer", status: "active", created_at: now, updated_at: now });
  for (const suffix of ["one", "two"]) await insert("sites", { id: `${id}-${suffix}`, customer_id: id, name: `QA Site ${suffix}`, site_type: "apartment", stage: "quoted", created_at: now, updated_at: now });
  const scopedSites = await request.get(`http://127.0.0.1:3210/rest/v1/${COLLECTION_TO_TABLE.sites}`, { params: {
    collection: "sites", customer_id_gen: `eq.${id}`, or: `(id.in.("${id}-one"),id.in.("${id}-two"))`,
  } });
  expect((await scopedSites.json()).map((row: { id: string }) => row.id).sort()).toEqual([`${id}-one`, `${id}-two`]);
  await insert("workRequired", { id: `${id}-work`, customer_id: id, site_id: `${id}-one`, title: "QA painting", status: "quotation_sent", priority: "medium", area_ids: [], created_at: now, updated_at: now });
  await insert("quotations", { id: `${id}-quote`, customer_id: id, site_id: `${id}-one`, quotation_no: "QA-85K", title: "QA priced work", status: "draft", revision_no: 0, valid_until: "2099-01-01", subtotal: 85000, tax_amount: 0, total_amount: 85000, work_order_ids: [], payment_terms: [],
    coverage: [{ id: `${id}-coverage`, work_required_id: `${id}-work`, area_ids: [], measurement_revision_ids: [], coverage_label: "QA painting", status: "proposed" }],
    scope_lines: [{ id: "paint", title: "Paint", quantity: 1, rate: 60000, amount: 60000, work_required_id: `${id}-work` }, { id: "extra", title: "Baas paith", quantity: 1, rate: 25000, amount: 25000 }], created_at: now, updated_at: now });
  await page.goto(`/workspace/customers/${id}`);
  const panel = page.getByRole("dialog", { name: "Record context panel" });
  const sections = panel.getByRole("navigation", { name: "Customer sections", exact: true });
  try { await expect(sections.getByRole("button")).toHaveCount(6); }
  catch (error) { await testInfo.attach("navigation-diagnostics", { body: diagnostics.join("\n"), contentType: "text/plain" }); throw error; }
  await expect(panel.getByText("Quoted Amount", { exact: true })).toBeVisible();
  await expect(panel.getByRole("alert").filter({ hasText: "Baas paith" })).toContainText("25,000");
  await sections.getByRole("button", { name: "Sales & quotations", exact: true }).click();
  const pipeline = panel.getByRole("region", { name: "Customer sales pipeline" });
  const title = await pipeline.getByRole("heading", { name: "QA painting" }).boundingBox();
  const quoteLink = pipeline.getByRole("button", { name: "QA-85K · draft" });
  const link = await quoteLink.boundingBox();
  expect(link!.x).toBeGreaterThan(title!.x);
  expect(Math.abs(link!.y - title!.y)).toBeLessThan(32);
  await quoteLink.click();
  await panel.getByRole("combobox", { name: "Work scope for Baas paith" }).selectOption(`${id}-coverage`);
  await expect(panel.getByText("Some priced items are not linked to a work scope")).toHaveCount(0);
  await page.goto(`/workspace/customers/${id}?tab=sites`);
  await expect(panel.getByRole("navigation", { name: "Site sections", exact: true })).toHaveCount(1);
  await panel.getByRole("combobox", { name: "Select site", exact: true }).selectOption(`${id}-two`);
  await expect(panel.getByRole("navigation", { name: "Site sections", exact: true })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByRole("navigation", { name: "Customer sections", exact: true }).getByRole("button", { name: "Finance", exact: true })).toBeVisible();
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("customer-site-mobile.png") });
  await page.goto(`/workspace/customers/${id}?tab=invoices`);
  await expect(panel.getByRole("navigation", { name: "Finance views", exact: true }).getByRole("button", { name: /^Invoices/ })).toHaveAttribute("aria-current", "page");
});
