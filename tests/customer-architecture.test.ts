import { describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { buildSeedDatabase } from "../src/lib/rdash/seed";
import { customerCommercialSummary } from "../src/lib/rdash/customer-commercial-summary";
import { coverageAcceptedValue, unallocatedQuotationLines } from "../src/lib/rdash/store/quotations-helpers";
import { createQuotationsSlice } from "../src/lib/rdash/store/slices/quotations";
import type { StoreContext } from "../src/lib/rdash/store/context";
import type { AcceptedScope, Quotation } from "../src/lib/rdash/types";

const quote = (): Quotation => ({ id: "quote", customer_id: "customer", site_id: "site", quotation_no: "Q-85", title: "Test", status: "accepted", revision_no: 0, valid_until: "2099-01-01", created_at: "2026-12-04", updated_at: "2026-12-04", payment_terms: [], work_order_ids: [], subtotal: 85_000, tax_amount: 0, total_amount: 85_000,
  coverage: [{ id: "cover", work_required_id: "work", area_ids: ["area"], measurement_revision_ids: [], coverage_label: "Paint", status: "accepted" }],
  scope_lines: [{ id: "paint", title: "Paint", quantity: 1, rate: 60_000, amount: 60_000, work_required_id: "work", area_id: "area" }, { id: "extra", title: "Baas paith", quantity: 1, rate: 25_000, amount: 25_000 }],
});

describe("customer commercial truth", () => {
  test("reports the 85k quote, 60k accepted snapshot and unassigned 25k separately", () => {
    const db = buildSeedDatabase();
    db.quotations = [quote()];
    db.acceptedScopes = [{ id: "scope", customer_id: "customer", accepted_value: 60_000, status: "in_work_order" } as AcceptedScope];
    const before = JSON.stringify(db);
    expect(customerCommercialSummary(db, "customer")).toEqual({ quoted: 85_000, accepted: 60_000,
      unallocated: [{ quotationId: "quote", quotationNo: "Q-85", amount: 25_000, titles: ["Baas paith"] }] });
    expect(JSON.stringify(db)).toBe(before);
  });
  test("omits superseded, cancelled, rejected and expired offers and other customers", () => {
    const db = buildSeedDatabase();
    db.acceptedScopes = [];
    db.quotations = [quote(), ...(["cancelled", "rejected", "expired"] as const).map((status) => ({ ...quote(), id: status, status })), { ...quote(), id: "old", superseded_by_quotation_id: "quote" }, { ...quote(), id: "other", customer_id: "other" }];
    expect(customerCommercialSummary(db, "customer").quoted).toBe(85_000);
  });
  test("does not flag legitimate partial acceptance or zero-priced rows as missing scope", () => {
    const q = quote();
    q.scope_lines[1].amount = 0;
    q.coverage[0].status = "proposed";
    expect(unallocatedQuotationLines(q)).toEqual([]);
    expect(coverageAcceptedValue(q, q.coverage[0])).toBe(60_000);
  });
  test("linking the custom row includes it in the selected scope, without changing its amount", () => {
    const q = quote();
    q.scope_lines[1].work_required_id = "work";
    expect(unallocatedQuotationLines(q)).toEqual([]);
    expect(coverageAcceptedValue(q, q.coverage[0])).toBe(85_000);
    q.scope_lines[1].area_id = "wrong-area";
    expect(unallocatedQuotationLines(q).map((line) => line.id)).toEqual(["extra"]);
  });
  test("acceptance cannot override missing scope and makes no partial write", () => {
    const q = { ...quote(), status: "sent" as const };
    const commitState = vi.fn();
    const slice = createQuotationsSlice({ get: () => ({ db: { quotations: [q] }, currentUser: () => ({ role: "Owner", name: "QA" }) }), commitState } as unknown as StoreContext);
    expect(() => slice.acceptQuotationForBidding("quote", { acceptWithWarnings: true })).toThrow("Link every priced item");
    expect(commitState).not.toHaveBeenCalled();
  });
});

describe("navigation consolidation contracts", () => {
  const source = (file: string) => readFileSync(file, "utf8");
  test("all existing customer tabs remain reachable in grouped navigation", () => {
    const code = source("src/components/rdash/modules/CustomerDeskPortfolio.tsx");
    expect(code).toContain('aria-label="Customer sections"');
    expect(code).toContain('tabs: ["payments", "invoices", "advances", "liabilities"]');
    expect(code).toContain('tabs: ["tasks", "visits", "history"]');
    expect(code).toContain('(selectedSite ? [selectedSite] : []).map');
    expect(code).toContain('row.status !== "cancelled"');
  });
  test("site record actions retain their concrete record", () => {
    const code = source("src/components/rdash/modules/SiteExecutionModule.tsx");
    for (const target of ['openDetail("visit", existingVisit.id)', 'openDetail("workOrder", workOrder.id)', 'openDetail("boq", boq.id)', 'openDetail("po", poId)', 'openContextCustomer(selectedSite.customer_id, "payments")']) expect(code).toContain(target);
    expect(code).not.toContain('setActiveModule("fieldOperations")');
    expect(code).not.toContain('<button key={quotation.id}');
  });
  test("embedded bidding is loaded only with contractor access", () => {
    const code = source("src/lib/rdash/server/entity-scoped-read.ts");
    const block = code.slice(code.indexOf('if (allowed.contractors) {'), code.indexOf('if (allowed.finance) {', code.indexOf('if (allowed.contractors) {')));
    expect(block).toContain('"contractorBids", "accepted_scope_id"');
  });
  test("media and audit actions have honest destinations rather than placeholder buttons", () => {
    const code = source("src/components/rdash/DetailPanel.tsx");
    expect(code).toContain('onClick={() => setEntityTab("links")}');
    expect(code).not.toContain("Verification/archival should be done");
    expect(code).not.toContain("Rollback requires domain-specific approval</Button>");
    expect(code).toContain("The original file link is unavailable.");
  });
});
