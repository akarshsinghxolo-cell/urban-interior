"use client";

import * as React from "react";
import { AlertCircle, Building2, HardHat, History, Package, Receipt, Truck, User, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDate, formatINR, titleCase } from "@/lib/rdash/format";
import { useRDashStore } from "@/lib/rdash/store";
import type { VendorPayment } from "@/lib/rdash/types";
import { EntityFilesCard } from "../EntityFilesCard";
import { EmptyContext, EntityStat, EntityTabs, LinkedRow } from "./DetailPanelPrimitives";
import { entityTypeToPanelKind } from "./navigation";

function asUnitLabel(db: any, unitId?: string) {
    const unit = db.master.units.find((entry: any) => entry.id === unitId);
    return unit ? `${unit.symbol} · ${unit.name}` : unitId || "—";
}

export function VendorRateEntityOverview({ rate }: { rate: any }) {
    const db = useRDashStore((s) => s.db);
    const openDetail = useRDashStore((s) => s.openDetail);
    const setActiveModule = useRDashStore((s) => s.setActiveModule);
    const [entityTab, setEntityTab] = React.useState("overview");
    const vendor = db.master.vendors.find((row: any) => row.id === rate.vendor_id);
    const scope = db.master.subcategoryArticleMap.find((row: any) => row.id === rate.work_required_article_id);
    const work = db.master.workSubcategories.find((row: any) => row.id === scope?.work_required_id);
    const category = db.master.workCategories.find((row: any) => row.id === work?.category_id);
    const variant = db.master.articleVariants.find((row: any) => row.id === rate.variant_id);
    const history = db.master.vendorRateHistories.filter((row: any) => row.vendor_rate_id === rate.id || (row.vendor_id === rate.vendor_id && row.work_required_article_id === rate.work_required_article_id && (row.variant_id || "") === (rate.variant_id || ""))).sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
    const sourceKind = entityTypeToPanelKind(rate.current_source_type === "PO" ? "po" : rate.current_source_type === "VENDOR_BILL" ? "vendorBill" : undefined);
    return <div className="h-full overflow-y-auto p-4 rd-scroll">
      <EntityTabs tabs={["overview", "history", "source", "actions"]} active={entityTab} onChange={setEntityTab}/>
      {entityTab === "overview" && <><div className="grid gap-3 sm:grid-cols-3"><EntityStat label="Active rate" value={formatINR(rate.rate || 0)}/><EntityStat label="Reference" value={formatINR(scope?.reference_rate || 0)}/><EntityStat label="History" value={history.length}/></div><div className="mt-3 rounded-lg border border-border bg-background p-3 text-xs"><p className="text-sm font-bold">{rate.article_name}</p><p className="mt-1 text-muted-foreground">{category?.name || "Category"} · {work?.name || "Work item"} · {variant?.name || "Standard"}</p><p className="mt-1 text-muted-foreground">Unit: {asUnitLabel(db, rate.unit_id || scope?.unit_id)} · MOQ {rate.moq || 0} · Delivery {rate.delivery_days || 0} days</p></div>{vendor ? <LinkedRow icon={<Truck className="h-3.5 w-3.5"/>} label="Vendor profile" value={`${vendor.name} · ${vendor.city || "—"}`} onClick={() => openDetail("vendor" as any, vendor.id)}/> : null}<EntityFilesCard entityType="vendor_rate" entityId={rate.id} title="Rate source files" manage showEmpty /></>}
      {entityTab === "history" && <div className="space-y-2">{history.map((row: any) => <div key={row.id} className="rounded-md border border-border bg-muted/20 p-2 text-xs"><div className="flex justify-between gap-2"><span className="font-semibold">{row.source_type} · {row.status}</span><span className="font-mono">{row.old_rate ? `${formatINR(row.old_rate)} → ` : ""}{formatINR(row.new_rate)}</span></div><p className="mt-1 text-[10px] text-muted-foreground">{row.changed_by || "System"} · {formatDate(row.created_at)} · {row.notes || "No notes"}</p></div>)}{!history.length ? <EmptyContext label="No rate history found."/> : null}</div>}
      {entityTab === "source" && <div className="space-y-2">{sourceKind && rate.current_source_id ? <LinkedRow icon={<History className="h-3.5 w-3.5"/>} label="Last source" value={`${rate.current_source_type} · ${rate.current_source_no || rate.current_source_id}`} onClick={() => openDetail(sourceKind, rate.current_source_id)}/> : <EmptyContext label="This rate was not created from a PO or vendor bill."/>}</div>}
      {entityTab === "actions" && <div className="grid gap-2 sm:grid-cols-2"><Button size="sm" onClick={() => setActiveModule("procurementInventory")}><Package className="mr-1.5 h-3.5 w-3.5"/>Create PO using rate</Button><Button size="sm" variant="outline" onClick={() => setActiveModule("vendorRates")}><Wallet className="mr-1.5 h-3.5 w-3.5"/>Update rate</Button>{vendor ? <Button size="sm" variant="outline" onClick={() => openDetail("vendor" as any, vendor.id)}><Truck className="mr-1.5 h-3.5 w-3.5"/>Open vendor</Button> : null}</div>}
    </div>;
}

export function VendorPaymentEntityOverview({ payment }: { payment: VendorPayment }) {
    const db = useRDashStore((s) => s.db);
    const openDetail = useRDashStore((s) => s.openDetail);
    const bill = db.vendorBills.find((row) => row.id === payment.vendor_bill_id);
    const po = bill?.po_id ? db.purchaseOrders.find((row) => row.id === bill.po_id) : undefined;
    const workOrderId = payment.work_order_id || bill?.work_order_id;
    const workOrder = workOrderId ? db.workOrders.find((row) => row.id === workOrderId) : undefined;
    const vendor = db.master.vendors.find((row) => row.id === payment.vendor_id);
    return <div className="h-full overflow-y-auto p-4 rd-scroll">
      <div className="grid gap-3 sm:grid-cols-3"><EntityStat label="Amount" value={formatINR(payment.amount || 0)}/><EntityStat label="Mode" value={titleCase(String(payment.mode || "—").replaceAll("_", " "))}/><EntityStat label="Status" value={titleCase(payment.status || "—")}/></div>
      <div className="mt-3 rounded-lg border border-border bg-background p-3 text-xs"><p className="text-sm font-bold">{payment.payment_no}</p><p className="mt-1 text-muted-foreground">{payment.vendor_name || vendor?.name || "Vendor"}{po ? ` · ${po.po_no}` : ""}{workOrder ? ` · ${workOrder.work_order_no}` : ""}</p><p className="mt-1 text-muted-foreground">Reference: <span className="font-mono">{payment.reference || "—"}</span></p>{payment.paid_at ? <p className="mt-1 text-muted-foreground">Paid {formatDate(payment.paid_at)}</p> : null}{payment.approved_by ? <p className="mt-1 text-muted-foreground">Approved by {payment.approved_by}</p> : null}</div>
      <EntityFilesCard entityType="vendor_payment" entityId={payment.id} title="Payment proof" manage showEmpty />
      <div className="mt-4 flex flex-wrap gap-2">{bill ? <Button size="sm" variant="outline" onClick={() => openDetail("vendorBill", bill.id)}><Receipt className="mr-1.5 h-3.5 w-3.5"/>Open bill</Button> : null}{workOrder ? <Button size="sm" variant="outline" onClick={() => openDetail("workOrder", workOrder.id)}><Building2 className="mr-1.5 h-3.5 w-3.5"/>Open work order</Button> : null}{vendor ? <Button size="sm" variant="outline" onClick={() => openDetail("vendor", vendor.id)}><Truck className="mr-1.5 h-3.5 w-3.5"/>Open vendor</Button> : null}</div>
    </div>;
}

export function ContractorBillEntityOverview({ bill }: { bill: any }) {
    const db = useRDashStore((s) => s.db);
    const openDetail = useRDashStore((s) => s.openDetail);
    const disputeContractorBill = useRDashStore((s) => s.disputeContractorBill);
    const resolveContractorBillDispute = useRDashStore((s) => s.resolveContractorBillDispute);
    const [entityTab, setEntityTab] = React.useState("overview");
    const workOrder = db.workOrders.find((row: any) => row.id === bill.work_order_id);
    const site = db.sites.find((row: any) => row.id === bill.site_id);
    const contractor = db.master.contractors.find((row: any) => row.id === bill.contractor_id);
    const customer = db.customers.find((row: any) => row.id === bill.customer_id);
    const payments = db.contractorPayments.filter((row: any) => row.contractor_bill_id === bill.id);
    const [disputeReason, setDisputeReason] = React.useState("");
    const [disputeOpen, setDisputeOpen] = React.useState(false);
    const handleDispute = () => {
        try {
            disputeContractorBill(bill.id, disputeReason.trim() || "Disputed from contractor bill detail panel");
            toast.success(`Bill ${bill.bill_no} marked as disputed.`);
            setDisputeOpen(false);
            setDisputeReason("");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not dispute bill");
        }
    };
    const handleResolve = () => {
        try {
            resolveContractorBillDispute(bill.id);
            toast.success(`Dispute resolved on ${bill.bill_no}.`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not resolve dispute");
        }
    };
    return <div className="h-full overflow-y-auto p-4 rd-scroll">
      <EntityTabs tabs={["overview", "payments", "actions"]} active={entityTab} onChange={setEntityTab}/>
      {entityTab === "overview" && <><div className="grid gap-3 sm:grid-cols-3"><EntityStat label="Bill amount" value={formatINR(bill.amount || 0)}/><EntityStat label="Paid" value={formatINR(bill.paid_amount || 0)}/><EntityStat label="Balance" value={formatINR(bill.balance_amount || 0)}/></div><div className="mt-3 rounded-lg border border-border bg-background p-3 text-xs"><p className="text-sm font-bold">{bill.bill_no}{bill.ra_no ? ` · ${bill.ra_no}` : ""}</p><p className="mt-1 text-muted-foreground">{bill.contractor_name || "Contractor"} · {workOrder?.work_order_no || "—"} · {site?.name || "—"}</p><p className="mt-1 text-muted-foreground">Status: <span className="font-semibold">{titleCase(bill.status || "—")}</span> · Progress {bill.progress_pct ?? "—"}% · Due {bill.due_date ? formatDate(bill.due_date) : "—"}</p>{bill.verified_at && <p className="mt-1 text-muted-foreground">Verified {formatDate(bill.verified_at)} by {bill.verified_by || "—"}</p>}{bill.status === "disputed" && bill.disputed_at && <p className="mt-1 text-destructive">Disputed {formatDate(bill.disputed_at)} by {bill.disputed_by || "—"}{bill.dispute_reason ? ` — ${bill.dispute_reason}` : ""}</p>}{bill.description && <p className="mt-2 text-foreground/80">{bill.description}</p>}</div><EntityFilesCard entityType="contractor_bill" entityId={bill.id} title="Contractor bill files" manage showEmpty /></>}
      {entityTab === "payments" && <div className="space-y-2">{payments.map((payment: any) => <LinkedRow key={payment.id} icon={<Wallet className="h-3.5 w-3.5"/>} label={payment.payment_no || "Payment"} value={`${titleCase(payment.status || "—")} · ${formatINR(payment.amount || 0)}`} onClick={() => openDetail("contractorPayment" as any, payment.id)}/>)}{!payments.length ? <EmptyContext label="No payments recorded against this bill yet."/> : null}</div>}
      {entityTab === "actions" && <div className="grid gap-2 sm:grid-cols-2">{customer && <Button size="sm" variant="outline" onClick={() => openDetail("customer" as any, customer.id)}><User className="mr-1.5 h-3.5 w-3.5"/>Open customer</Button>}{workOrder && <Button size="sm" variant="outline" onClick={() => openDetail("workOrder", workOrder.id)}><Building2 className="mr-1.5 h-3.5 w-3.5"/>Open work order</Button>}{contractor && <Button size="sm" variant="outline" onClick={() => openDetail("contractor" as any, contractor.id)}><HardHat className="mr-1.5 h-3.5 w-3.5"/>Open contractor</Button>}{bill.status === "disputed" ? <Button size="sm" variant="outline" onClick={handleResolve} title="Restore the bill to verified status so it can re-enter the payment release flow."><History className="mr-1.5 h-3.5 w-3.5"/>Resolve dispute</Button> : <Button size="sm" variant="destructive" onClick={() => setDisputeOpen((value) => !value)} title="Mark this bill as disputed — payment release will be frozen until the dispute is resolved."><AlertCircle className="mr-1.5 h-3.5 w-3.5"/>Dispute bill</Button>}{disputeOpen && bill.status !== "disputed" && <div className="sm:col-span-2 rounded-md border border-destructive/30 bg-destructive/[0.04] p-2"><label className="text-[10px] font-semibold uppercase text-muted-foreground">Dispute reason</label><Input value={disputeReason} onChange={(event) => setDisputeReason(event.target.value)} placeholder="e.g. Rate mismatch on line 3 — re-measurement required." className="h-8 text-xs"/><div className="mt-1 flex gap-2"><Button size="sm" variant="destructive" className="h-7 text-xs" onClick={handleDispute}>Confirm dispute</Button></div></div>}</div>}
    </div>;
}

export function ContractorPaymentEntityOverview({ payment }: { payment: any }) {
    const db = useRDashStore((s) => s.db);
    const openDetail = useRDashStore((s) => s.openDetail);
    const holdContractorPayment = useRDashStore((s) => s.holdContractorPayment);
    const cancelContractorPayment = useRDashStore((s) => s.cancelContractorPayment);
    const [entityTab, setEntityTab] = React.useState("overview");
    const bill = db.contractorBills.find((row: any) => row.id === payment.contractor_bill_id);
    const workOrder = db.workOrders.find((row: any) => row.id === payment.work_order_id);
    const site = db.sites.find((row: any) => row.id === payment.site_id);
    const contractor = db.master.contractors.find((row: any) => row.id === payment.contractor_id);
    const [actionReason, setActionReason] = React.useState("");
    const [actionOpen, setActionOpen] = React.useState<null | "hold" | "cancel">(null);
    const canActOnPayment = payment.status === "pending" || payment.status === "approved";
    const handleHold = () => {
        try {
            holdContractorPayment(payment.id, actionReason.trim() || "Held from contractor payment detail panel");
            toast.success(`Payment ${payment.payment_no} held.`);
            setActionOpen(null);
            setActionReason("");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not hold payment");
        }
    };
    const handleCancel = () => {
        try {
            cancelContractorPayment(payment.id, actionReason.trim() || "Cancelled from contractor payment detail panel");
            toast.success(`Payment ${payment.payment_no} cancelled.`);
            setActionOpen(null);
            setActionReason("");
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not cancel payment");
        }
    };
    return <div className="h-full overflow-y-auto p-4 rd-scroll">
      <EntityTabs tabs={["overview", "actions"]} active={entityTab} onChange={setEntityTab}/>
      {entityTab === "overview" && <><div className="grid gap-3 sm:grid-cols-3"><EntityStat label="Amount" value={formatINR(payment.amount || 0)}/><EntityStat label="Mode" value={titleCase(String(payment.mode || "—").replaceAll("_", " "))}/><EntityStat label="Status" value={titleCase(payment.status || "—")}/></div><div className="mt-3 rounded-lg border border-border bg-background p-3 text-xs"><p className="text-sm font-bold">{payment.payment_no}</p><p className="mt-1 text-muted-foreground">{payment.contractor_name || "Contractor"} · {workOrder?.work_order_no || "—"} · {site?.name || "—"}</p><p className="mt-1 text-muted-foreground">Reference: <span className="font-mono">{payment.reference || "—"}</span></p>{payment.approved_at && <p className="mt-1 text-muted-foreground">Approved {formatDate(payment.approved_at)} by {payment.approved_by || "—"}</p>}{payment.paid_at && <p className="mt-1 text-muted-foreground">Paid {formatDate(payment.paid_at)}</p>}{payment.status === "held" && payment.held_at && <p className="mt-1 text-warning">Held {formatDate(payment.held_at)} by {payment.held_by || "—"}{payment.hold_reason ? ` — ${payment.hold_reason}` : ""}</p>}{payment.status === "cancelled" && payment.cancelled_at && <p className="mt-1 text-destructive">Cancelled {formatDate(payment.cancelled_at)} by {payment.cancelled_by || "—"}{payment.cancel_reason ? ` — ${payment.cancel_reason}` : ""}</p>}</div><EntityFilesCard entityType="contractor_payment" entityId={payment.id} title="Payment proof" manage showEmpty /></>}
      {entityTab === "actions" && <div className="grid gap-2 sm:grid-cols-2">{bill && <Button size="sm" variant="outline" onClick={() => openDetail("contractorBill" as any, bill.id)}><Receipt className="mr-1.5 h-3.5 w-3.5"/>Open bill</Button>}{workOrder && <Button size="sm" variant="outline" onClick={() => openDetail("workOrder", workOrder.id)}><Building2 className="mr-1.5 h-3.5 w-3.5"/>Open work order</Button>}{contractor && <Button size="sm" variant="outline" onClick={() => openDetail("contractor" as any, contractor.id)}><HardHat className="mr-1.5 h-3.5 w-3.5"/>Open contractor</Button>}{canActOnPayment && <Button size="sm" variant="outline" onClick={() => setActionOpen(actionOpen === "hold" ? null : "hold")} title="Freeze this payment pending investigation."><AlertCircle className="mr-1.5 h-3.5 w-3.5"/>Hold payment</Button>}{canActOnPayment && <Button size="sm" variant="destructive" onClick={() => setActionOpen(actionOpen === "cancel" ? null : "cancel")} title="Void this payment entirely."><XCircle className="mr-1.5 h-3.5 w-3.5"/>Cancel payment</Button>}{actionOpen && <div className="sm:col-span-2 rounded-md border border-destructive/30 bg-destructive/[0.04] p-2"><label className="text-[10px] font-semibold uppercase text-muted-foreground">{actionOpen === "hold" ? "Hold reason" : "Cancel reason"}</label><Input value={actionReason} onChange={(event) => setActionReason(event.target.value)} placeholder={actionOpen === "hold" ? "e.g. Awaiting invoice reconciliation." : "e.g. Duplicate payment — entered in error."} className="h-8 text-xs"/><div className="mt-1 flex gap-2"><Button size="sm" variant={actionOpen === "hold" ? "outline" : "destructive"} className="h-7 text-xs" onClick={actionOpen === "hold" ? handleHold : handleCancel}>Confirm {actionOpen}</Button></div></div>}{!canActOnPayment && <EmptyContext label={`No hold/cancel actions available — payment is already ${payment.status}.`}/>}</div>}
    </div>;
}
