import { expectTokens } from "./helpers/source-contract";
import { describe, expect, test } from "vitest";
import { testFile } from "./test-file";

const source = async (path: string) => testFile(path).text();

/**
 * Mobile horizontal-overflow contracts at 390px.
 */
describe("Mobile round 16 — drawer / dialog overflow fixes", () => {
  test("DetailPanel drawer body clamps horizontal overflow and header actions keep their size", async () => {
    const panel = await source("src/components/rdash/DetailPanel.tsx");
    expectTokens(panel, ['<div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden rd-scroll">']);
    expectTokens(panel, ['<div className="flex shrink-0 items-center gap-0.5">']);
  });

  test("CustomerSitesDialog body hides horizontal overflow and the form can shrink as a grid item", async () => {
    const dialog = await source("src/components/rdash/CustomerSitesDialog.tsx");
    expectTokens(dialog, ['className="min-h-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-5 py-4 rd-scroll"']);
    expectTokens(dialog, ['<form className="flex h-full min-h-0 min-w-0 flex-col" onSubmit=']);
    expectTokens(dialog, ['<DialogFooter className="shrink-0 border-t border-border px-5 py-3">']);
  });

  test("CustomerSiteDraftCard header button no longer contributes nowrap min-content", async () => {
    const card = await source("src/components/rdash/CustomerSiteDraftCard.tsx");
    expectTokens(card, ['className="w-0 min-w-0 flex-1 flex items-center gap-2 text-left"']);
  });

  test("CustomerWorkRequiredDraftSection select shrinks instead of forcing a min-w-40 track", async () => {
    const section = await source("src/components/rdash/CustomerWorkRequiredDraftSection.tsx");
    expectTokens(section, ["w-auto min-w-0 max-w-full shrink basis-28"]);
    expectTokens(section, ["break-words whitespace-normal text-xs font-semibold leading-snug"]);
    expect(section).not.toContain('className="truncate text-xs font-semibold"');
    expect(section).not.toContain("min-w-40");
  });

  test("ThreadPanel LineItemTable scrolls horizontally inside its own wrapper", async () => {
    const thread = await source("src/components/rdash/ThreadPanel.tsx");
    expectTokens(thread, ['className="rd-scroll overflow-x-auto rounded-lg border border-border"']);
  });

  test("RDashApp module content host clamps horizontal overflow", async () => {
    const app = await source("src/components/rdash/RDashApp.tsx");
    expectTokens(app, ['className="rd-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-20 lg:pb-0"']);
  });
});

describe("Mobile round 16 — restored Customer Desk", () => {
  test("safe customer cards can shrink without reintroducing the first-customer fallback", async () => {
    const desk = await source("src/components/rdash/modules/CustomerDesk.tsx");
    expectTokens(desk, ['<div className="min-w-0 flex-1">']);
    expectTokens(desk, ['<p className="min-w-0 flex-1 truncate text-sm font-bold">']);
    expect(desk).not.toContain("|| db.customers[0]");
  });

  test("Customer portfolio groups wrap inside the drawer without hiding finance tabs", async () => {
    const portfolio = await source("src/components/rdash/modules/CustomerDeskPortfolio.tsx");
    expectTokens(portfolio, ['aria-label="Customer sections"', "mt-4 flex flex-wrap gap-1 border-b border-border"]);
    expect(portfolio).toContain('key: "payments"');
    expect(portfolio).toContain('key: "liabilities"');
  });

  test("canonical Customer capture preserves the requested phone bottom-sheet layout", async () => {
    const capture = await source("src/components/rdash/customer/CustomerWorkCaptureDialog.tsx");
    expect(capture).toContain("flex items-end justify-center");
    expect(capture).toContain("max-h-[96vh] w-full max-w-4xl overflow-hidden rounded-t-2xl");
    expect(capture).toContain("max-h-[60vh] space-y-2 overflow-y-auto overflow-x-hidden");
    expect(capture).toContain("Capture detailed area");
  });

  test("the duplicate Measurement sheet is retired in favor of Customer capture", async () => {
    const capture = await source("src/components/rdash/customer/CustomerWorkCaptureDialog.tsx");
    expect(await testFile("src/components/rdash/customer/CustomerMeasurementDialog.tsx").exists()).toBe(false);
    expect(capture).toContain("flex items-end justify-center");
    expect(capture).toContain("CustomerAreaDimensionsFields");
  });
});
