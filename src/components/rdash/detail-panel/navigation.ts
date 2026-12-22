import type { DetailPanelKind } from "@/lib/rdash/store/ui-types";

export type OpenableDetailKind = Exclude<DetailPanelKind, null>;

/** Keep external entity names at the boundary; detail views use one canonical name. */
export function entityTypeToPanelKind(entityType?: string): OpenableDetailKind | undefined {
    const normalized = (entityType || "").replaceAll("-", "_");
    const map: Record<string, OpenableDetailKind> = {
        customer: "customer",
        site: "site",
        room: "area",
        area: "area",
        workRequired: "workRequired",
        work_required: "workRequired",
        quotation: "quotation",
        workOrder: "workOrder",
        work_order: "workOrder",
        boq: "boq",
        purchase_order: "po",
        po: "po",
        grn: "grn",
        dispatch: "dispatch",
        inventory: "inventory",
        vendor_bill: "vendorBill",
        vendorBill: "vendorBill",
        vendor_payment: "vendorPayment",
        vendorPayment: "vendorPayment",
        contractor_bill: "contractorBill",
        contractor_payment: "contractorPayment",
        payment: "payment",
        invoice: "invoice",
        task: "task",
        followup: "followup",
        visit: "visit",
        commission: "commission",
        blocked: "blocked",
        vendor: "vendor",
        vendor_rate: "vendorRate",
        vendorRate: "vendorRate",
        contractor: "contractor",
        staff: "staff",
        media: "media",
        file_asset: "media",
        audit: "audit",
    };
    return map[entityType || ""] || map[normalized];
}
