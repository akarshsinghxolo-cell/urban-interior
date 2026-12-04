import type { RDashDatabase } from "./types";
import { unallocatedQuotationLines } from "./store/quotations-helpers";

/** Offered prices and accepted scope snapshots are different commercial facts. */
export function customerCommercialSummary(db: RDashDatabase, customerId: string) {
  const quotations = db.quotations.filter((quote) => quote.customer_id === customerId
    && !quote.superseded_by_quotation_id && ["draft", "sent", "accepted"].includes(quote.status));
  const scopes = db.acceptedScopes.filter((scope) => scope.customer_id === customerId && scope.status !== "cancelled");
  return {
    quoted: quotations.reduce((sum, quote) => sum + quote.total_amount, 0),
    accepted: scopes.reduce((sum, scope) => sum + scope.accepted_value, 0),
    unallocated: quotations.flatMap((quote) => {
      const lines = unallocatedQuotationLines(quote);
      return lines.length ? [{ quotationId: quote.id, quotationNo: quote.quotation_no,
        amount: lines.reduce((sum, line) => sum + line.amount, 0), titles: lines.map((line) => line.title) }] : [];
    }),
  };
}
