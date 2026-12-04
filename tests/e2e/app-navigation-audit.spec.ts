import { expect, test } from "@playwright/test";
import { WORKSPACE_ROUTE_DEFINITIONS } from "../../src/lib/rdash/workspace-routes";

// Read-only page smoke. Does not click destructive or external-service actions.
for (const route of WORKSPACE_ROUTE_DEFINITIONS) {
  test(`registered destination renders: ${route.moduleId}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.goto(route.canonicalPath);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator('main [role="tabpanel"]:not([hidden])').first()).toBeVisible();
    await expect(page.getByText("Application error: a client-side exception has occurred", { exact: false })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
