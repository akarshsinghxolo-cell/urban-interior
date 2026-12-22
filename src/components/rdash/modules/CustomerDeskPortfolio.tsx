"use client";

import * as React from "react";
import {
  Activity,
  AlertTriangle,
  Bike,
  Building,
  FileText,
  ListChecks,
  MapPin,
  MessageCircle,
  Phone,
  Pencil,
  Plus,
  Receipt,
  Send,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import {
  useRDashStore,
  siteFinancials,
  type ContextCustomerTab,
} from "@/lib/rdash/store";
import { customerMapHref, customerProgress, customerRapidoHref, customerSiteLocalPlusCode, customerWhatsappHref } from "@/lib/rdash/customer-progress";
import { isValidIndianMobile, sanitizeIndianMobile } from "@/lib/rdash/phone-validation";
import { staffNameForId } from "@/lib/rdash/staff-directory";
import { isCustomerLinked } from "@/lib/rdash/customer-relations";
import { customerHistoryEntries, type CustomerHistoryEntry } from "@/lib/rdash/customer-desk-queries";
import { acceptedScopeOverlapsCoverage } from "@/lib/rdash/store/quotations-helpers";
import { customerCommercialSummary } from "@/lib/rdash/customer-commercial-summary";
import {
  formatDate,
  formatINR,
  formatINRShort,
  indiaBusinessDate,
  invoiceStatusStyle,
  paymentStatusStyle,
  quotationStatusStyle,
  relativeDay,
  taskStatusStyle,
} from "@/lib/rdash/format";
import { Avatar, EmptyState, MetricCard, StatusBadge } from "../primitives";
import { CustomerSitesDialog } from "../CustomerSitesDialog";
import { CustomerWorkRequiredDialog as WorkRequiredCreateDialog } from "../customer/CustomerWorkRequiredDialog";
import { CustomerWorkCaptureDialog } from "../customer/CustomerWorkCaptureDialog";
import { EntityFilesCard } from "../EntityFilesCard";
import { RecordPaymentDialog } from "../ActionDialogs";
import { CustomerSalesProgress } from "../customer/CustomerSalesProgress";
import { CustomerMediaGallery } from "../customer/CustomerMediaGallery";

const SiteExecutionWorkspace = React.lazy(() => import("./SiteExecutionModule").then((module) => ({ default: module.SiteExecutionWorkspace })));

/**
 * Customer 360° portfolio.
 *
 * This file intentionally contains only Customer context, aggregation and
 * launchers. Area / Work Required capture and Quotation business workflows are
 * implemented once in Customer-owned canonical components and are launched
 * from here and from the other modules.
 */
export function CustomerPortfolioDrawerContent({ customerId }: { customerId: string }) {
  const db = useRDashStore((state) => state.db);
  const detailPanel = useRDashStore((state) => state.detailPanel);
  const contextHistory = useRDashStore((state) => state.contextHistory);
  const contextHistoryIndex = useRDashStore((state) => state.contextHistoryIndex);
  const setContextCustomerTab = useRDashStore((state) => state.setContextCustomerTab);
  const openCreateDialog = useRDashStore((state) => state.openCreateDialog);
  const openActionDialog = useRDashStore((state) => state.openActionDialog);
  const openDetail = useRDashStore((state) => state.openDetail);
  const setActiveModule = useRDashStore((state) => state.setActiveModule);
  const currentUser = useRDashStore((state) => state.currentUser);

  const customer = db.customers.find((row) => row.id === customerId);
  const currentContextEntry = contextHistory[contextHistoryIndex];
  const isContextCustomer = detailPanel.fromModule === "context"
    && detailPanel.kind === "customer"
    && detailPanel.recordId === customerId
    && currentContextEntry?.recordId === customerId;
  const [localTab, setLocalTab] = React.useState<ContextCustomerTab>("overview");
  const tab = isContextCustomer ? currentContextEntry?.customerTab || "overview" : localTab;
  const selectTab = (next: ContextCustomerTab) => {
    if (isContextCustomer) setContextCustomerTab(next);
    else setLocalTab(next);
  };

  const [customerForm, setCustomerForm] = React.useState<{ autoAddSite?: boolean; expandSiteId?: string } | null>(null);
  const [createWorkRequiredSiteId, setCreateWorkRequiredSiteId] = React.useState<string | null>(null);
  const [captureWorkRequiredId, setCaptureWorkRequiredId] = React.useState<string | null>(null);
  const [advanceDialogOpen, setAdvanceDialogOpen] = React.useState(false);
  const [selectedSiteId, setSelectedSiteId] = React.useState<string | null>(null);

  if (!customer) return <EmptyState title="Customer not found" description="This Customer record is no longer available." />;

  const customerNotes = customer.notes?.trim();
  const sites = db.sites.filter((row) => row.customer_id === customerId && !row.is_archived);
  const selectedSite = sites.find((site) => site.id === selectedSiteId) || sites[0];
  const mobile = sanitizeIndianMobile(customer.phone);
  const whatsappHref = customerWhatsappHref(customer.whatsapp || customer.phone);
  const siteDirections = sites.map((site) => ({
    id: site.id,
    name: site.name,
    href: customerMapHref([site.address, site.locality, site.city].filter(Boolean).join(", "), site.latitude, site.longitude)
      || (/^https?:\/\//i.test(site.map_url || "") ? site.map_url : undefined),
  })).filter((site) => site.href);
  const currentStaffId = currentUser().staffId;
  const hasOfficeGps = (row: (typeof db.master.staff)[number]) =>
    row.attendance_policy?.office_latitude != null && row.attendance_policy?.office_longitude != null;
  const officeStaff = db.master.staff.find((row) => row.id === currentStaffId && hasOfficeGps(row))
    || db.master.staff.find(hasOfficeGps);
  const office = officeStaff?.attendance_policy;
  const rapidoPickup = office ? {
    latitude: office.office_latitude,
    longitude: office.office_longitude,
    city: officeStaff?.city || "Gorakhpur",
  } : {
    query: "Urban Interior & Decor Taramandal Gorakhpur",
    city: "Gorakhpur",
  };
  const rapidoDestinations = sites.map((site) => ({
    id: site.id,
    name: site.name,
    plusCode: customerSiteLocalPlusCode(site.latitude, site.longitude),
    href: customerRapidoHref(rapidoPickup, {
      latitude: site.latitude,
      longitude: site.longitude,
      city: site.city || officeStaff?.city,
    }),
  })).filter((site): site is typeof site & { plusCode: string; href: string } => Boolean(site.plusCode && site.href));
  const siteIds = new Set(sites.map((row) => row.id));
  const workRequired = db.workRequired.filter((row) => row.customer_id === customerId || (row.site_id ? siteIds.has(row.site_id) : false));
  const quotations = db.quotations.filter((row) => row.customer_id === customerId);
  const payments = db.payments.filter((row) => row.customer_id === customerId);
  const visits = db.visits.filter((row) => row.customer_id === customerId);
  const invoices = db.invoices.filter((row) => row.customer_id === customerId);
  const tasks = db.tasks.filter((row) => isCustomerLinked(db, row, customerId));
  const workOrders = db.workOrders.filter((row) => row.customer_id === customerId);
  const workOrderIds = new Set(workOrders.map((row) => row.id));
  const receipts = db.customerReceipts.filter((row) => isCustomerLinked(db, row, customerId));
  const advances = payments.filter((row) => row.is_advance);
  const advanceIds = new Set(advances.map((row) => row.id));
  const advanceReceived = db.customerReceipts
    .filter((row) => row.payment_id && advanceIds.has(row.payment_id))
    .reduce((sum, row) => sum + row.amount, 0);
  const acceptedScopes = db.acceptedScopes.filter((row) => row.customer_id === customerId && row.status !== "cancelled");
  const overlappingAcceptedScopeIds = new Set(acceptedScopes.flatMap((scope, index) =>
    acceptedScopes.slice(index + 1)
      .filter((other) => other.quotation_id !== scope.quotation_id && acceptedScopeOverlapsCoverage(scope, other))
      .flatMap((other) => [scope.id, other.id])));
  const vendorBills = db.vendorBills.filter((bill) => {
    if (bill.status === "paid") return false;
    const po = bill.po_id ? db.purchaseOrders.find((row) => row.id === bill.po_id) : undefined;
    return Boolean(po?.work_order_id && workOrderIds.has(po.work_order_id));
  });
  const contractorCosts = db.workOrderCostLines.filter((row) => workOrderIds.has(row.work_order_id) && row.type === "contractor");
  const contractorApprovals = db.actions.filter((row) =>
    row.status === "pending" && row.linked_record_type === "contractor_payment" && workOrders.some((workOrder) => workOrder.id === row.linked_record_id),
  );
  const references = db.entityReferenceAssignments.filter((row) => isCustomerLinked(db, row, customerId));
  const progress = customerProgress(db, customerId);

  const relatedEntityIds = new Set<string>([customerId]);
  [
    ...sites,
    ...workRequired,
    ...quotations,
    ...payments,
    ...visits,
    ...invoices,
    ...tasks,
    ...workOrders,
  ].forEach((row) => relatedEntityIds.add(row.id));
  db.areas.filter((row) => row.site_id && siteIds.has(row.site_id)).forEach((row) => relatedEntityIds.add(row.id));
  const relatedFiles = db.entityFileAttachments.filter((row) => relatedEntityIds.has(row.entity_id));
  const relatedWorkflowFiles = relatedFiles.filter((row) => row.entity_id !== customerId);
  const historyEntries = customerHistoryEntries(db, customerId);

  const commercial = customerCommercialSummary(db, customerId);
  const unlinkedReceipts = receipts.filter((row) => !row.payment_id).reduce((sum, row) => sum + row.amount, 0);
  const paymentMirror = payments.reduce((sum, row) => sum + (row.received_amount || (row.status === "received" ? row.amount : 0)), 0);
  const totalReceived = unlinkedReceipts + paymentMirror;
  const totalInvoiced = invoices.filter((row) => row.status !== "cancelled").reduce((sum, row) => sum + (row.total_amount || 0), 0);
  const totalReceivable = invoices.filter((row) => row.status !== "cancelled").reduce((sum, row) => sum + (row.balance_amount || 0), 0);
  const vendorLiability = vendorBills.reduce((sum, row) => sum + (row.total_amount || 0), 0);
  const contractorIncurred = contractorCosts.reduce((sum, row) => sum + (row.amount || 0), 0);

  const tabs: Array<{ key: ContextCustomerTab; label: string; icon: React.ReactNode }> = [
    { key: "overview", label: "Overview", icon: <Activity className="h-3.5 w-3.5" /> },
    { key: "pipeline", label: "Sales pipeline", icon: <Activity className="h-3.5 w-3.5" /> },
    { key: "sites", label: `Sites (${sites.length})`, icon: <Building className="h-3.5 w-3.5" /> },
    { key: "tasks", label: `Tasks (${tasks.length})`, icon: <ListChecks className="h-3.5 w-3.5" /> },
    { key: "quotations", label: `Quotations (${quotations.length})`, icon: <FileText className="h-3.5 w-3.5" /> },
    { key: "payments", label: `Payments (${payments.length})`, icon: <Wallet className="h-3.5 w-3.5" /> },
    { key: "invoices", label: `Invoices (${invoices.length})`, icon: <Receipt className="h-3.5 w-3.5" /> },
    { key: "advances", label: `Advances (${advances.length})`, icon: <Wallet className="h-3.5 w-3.5" /> },
    { key: "liabilities", label: `Liabilities (${vendorBills.length + contractorApprovals.length})`, icon: <AlertTriangle className="h-3.5 w-3.5" /> },
    { key: "visits", label: `Visits (${visits.length})`, icon: <MapPin className="h-3.5 w-3.5" /> },
    { key: "history", label: `History & notes (${historyEntries.length})`, icon: <Activity className="h-3.5 w-3.5" /> },
    { key: "files", label: `Files (${references.length + relatedFiles.length})`, icon: <FileText className="h-3.5 w-3.5" /> },
  ];

  const sections: Array<{ label: string; tabs: ContextCustomerTab[] }> = [
    { label: "Overview", tabs: ["overview"] },
    { label: "Sales & quotations", tabs: ["pipeline", "quotations"] },
    { label: `Sites (${sites.length})`, tabs: ["sites"] },
    { label: "Finance", tabs: ["payments", "invoices", "advances", "liabilities"] },
    { label: "Activity", tabs: ["tasks", "visits", "history"] },
    { label: "Files", tabs: ["files"] },
  ];
  const section = sections.find((entry) => entry.tabs.includes(tab)) ?? sections[0];

  return (
    <div className="rounded-[var(--panel-radius)] border border-border bg-card p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar name={customer.name} size={44} />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold">{customer.name}</h2>
            <p className="text-xs text-muted-foreground">{customer.phone || "No phone"}{customer.email ? ` · ${customer.email}` : ""}</p>
            <p className="mt-1 text-xs text-foreground/70">{progress.summary}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge label={progress.label} className="border-primary/20 bg-primary/10 text-primary" />
          <Button size="sm" variant="outline" onClick={() => setCustomerForm({})}><Pencil className="mr-1 h-3.5 w-3.5" />Edit customer</Button>
        </div>
      </div>

      <div role="group" aria-label="Customer quick actions" className="mt-4 flex flex-wrap gap-2">
        {isValidIndianMobile(mobile, { allowEmpty: false }) && <Button size="sm" variant="outline" asChild><a href={`tel:${mobile}`}><Phone className="mr-1 h-3.5 w-3.5" />Call</a></Button>}
        {whatsappHref && <Button size="sm" variant="outline" asChild><a href={whatsappHref} target="_blank" rel="noreferrer"><MessageCircle className="mr-1 h-3.5 w-3.5" />WhatsApp</a></Button>}
        {siteDirections.length > 0 && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="sm" variant="outline"><MapPin className="mr-1 h-3.5 w-3.5" />Directions</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[calc(100vw-2rem)]">
            {siteDirections.map((site) => <DropdownMenuItem key={site.id} asChild><a href={site.href} target="_blank" rel="noreferrer" className="whitespace-normal break-words">{site.name}</a></DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>}
        {rapidoDestinations.length > 0 && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="sm" variant="outline"><Bike className="mr-1 h-3.5 w-3.5" />Book Rapido</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[calc(100vw-2rem)]">
            {rapidoDestinations.map((site) => <DropdownMenuItem key={site.id} asChild>
              <a href={site.href} target="_blank" rel="noreferrer" className="whitespace-normal break-words">
                {site.name} · {site.plusCode}
              </a>
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>}
        <Button size="sm" variant="outline" onClick={() => selectTab("sites")}><Building className="mr-1 h-3.5 w-3.5" />Manage site work</Button>
        <Button size="sm" variant="outline" onClick={() => selectTab("payments")}><Wallet className="mr-1 h-3.5 w-3.5" />Manage payments</Button>
        <Button size="sm" onClick={() => openCreateDialog({ kind: "quotation", customerId })}><FileText className="mr-1 h-3.5 w-3.5" />Create quotation</Button>
        <Button size="sm" variant="outline" onClick={() => openCreateDialog({ kind: "visit", customerId })}><MapPin className="mr-1 h-3.5 w-3.5" />Schedule visit</Button>
        <Button size="sm" variant="outline" onClick={() => openActionDialog("record-payment", customerId)}><Wallet className="mr-1 h-3.5 w-3.5" />Add collection milestone</Button>
      </div>

      <nav aria-label="Customer sections" className="mt-4 flex flex-wrap gap-1 border-b border-border pb-2">
        {sections.map((entry) => <button key={entry.tabs[0]} type="button" aria-current={entry === section ? "page" : undefined} onClick={() => selectTab(entry.tabs[0])} className={`rounded-md px-3 py-2 text-xs font-semibold ${entry === section ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>{entry.label}</button>)}
      </nav>
      {section.tabs.length > 1 && <nav aria-label={`${section.label} views`} className="mt-2 flex flex-wrap gap-1">
        {tabs.filter((entry) => section.tabs.includes(entry.key)).map((entry) => <button key={entry.key} type="button" aria-current={tab === entry.key ? "page" : undefined} onClick={() => selectTab(entry.key)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-semibold ${tab === entry.key ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-muted"}`}>{entry.icon}{entry.label}</button>)}
      </nav>}

      <div className="mt-4">
        {tab === "pipeline" && <CustomerSalesProgress customerId={customerId} />}
        {tab === "overview" && (
          <div className="space-y-4">
            <section>
              <h3 className="mb-2 text-xs font-bold uppercase text-muted-foreground">Financial Summary</h3>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
                <MetricCard label="Quoted Amount" value={formatINR(commercial.quoted)} hint="Current draft, sent and accepted quotes; includes tax" tone="default" />
                <MetricCard label="Accepted scope" value={formatINR(commercial.accepted)} hint="Approved work scope before tax" tone="primary" />
                <MetricCard label="Collected" value={formatINRShort(totalReceived)} tone="success" />
                <MetricCard label="Invoiced" value={formatINRShort(totalInvoiced)} tone="default" />
                <MetricCard label="Receivable" value={formatINRShort(totalReceivable)} tone="warning" />
              </div>
              {commercial.unallocated.map((entry) => <div key={entry.quotationId} role="alert" className="mt-2 rounded-md border border-warning/30 bg-warning/5 p-3 text-xs">
                <p><strong>{formatINR(entry.amount)} is not assigned to a work scope.</strong> {entry.titles.join(", ")} is included in {entry.quotationNo}, but is not part of its accepted scope total. Review the quotation; issued work orders are not changed automatically.</p>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => openDetail("quotation", entry.quotationId)}>Review quotation scope</Button>
              </div>)}
              {overlappingAcceptedScopeIds.size > 0 && <div role="alert" className="mt-2 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/5 p-2.5 text-xs text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning"/><span><strong>Commercial review required:</strong> {overlappingAcceptedScopeIds.size} active accepted scope(s) overlap across different quotations. The Accepted total keeps the stored values visible but should not be relied on until the earlier or replacement scope is cancelled.</span></div>}
            </section>
            {customerNotes && <section aria-label="Customer notes">
              <h3 className="mb-2 text-xs font-bold uppercase text-muted-foreground">Customer Notes</h3>
              <p className="whitespace-pre-line rounded-lg border border-border bg-background p-3 text-sm text-foreground">{customerNotes}</p>
            </section>}
            <section>
              <div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-bold uppercase text-muted-foreground">Sites</h3><Button size="sm" variant="outline" onClick={() => setCustomerForm({ autoAddSite: true })}><Plus className="mr-1 h-3.5 w-3.5" />Add site</Button></div>
              <div className="grid gap-2 sm:grid-cols-2">
                {sites.map((site) => {
                  const financials = siteFinancials(db, site.id);
                  return <button key={site.id} type="button" onClick={() => { setSelectedSiteId(site.id); selectTab("sites"); }} className="rounded-lg border border-border bg-background p-3 text-left hover:bg-accent/20">
                    <p className="font-semibold">{site.name}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{site.locality || site.city || site.address || "Location pending"}</p>
                    <div className="mt-2 grid grid-cols-3 gap-1 text-[10px]"><span>Collected {formatINRShort(financials.collected)}</span><span>Invoiced {formatINRShort(financials.invoiced)}</span><span>Due {formatINRShort(financials.receivable)}</span></div>
                  </button>;
                })}
                {!sites.length && <EmptyState title="No sites" description="Add the first Customer Site to define Areas and Work Required." />}
              </div>
            </section>
            <details className="rounded-lg border border-border p-3 text-sm">
              <summary className="cursor-pointer font-semibold">How this customer's work is organised</summary>
              <ol className="mt-3 list-decimal space-y-2 pl-5 text-xs">
                <li><strong>Customer:</strong> the person or company, with all sites and money in one place.</li>
                <li><strong>Site → Areas → Work Required:</strong> where the work is, its measurements, and what the customer wants.</li>
                <li><strong>Quotation → Accepted scope:</strong> the price offered, then the specific work approved by the customer.</li>
                <li><strong>Work order:</strong> the contractor assignment, dates, materials, progress and costs for approved work.</li>
                <li><strong>Finance:</strong> collection milestones, receipts, invoices and outstanding bills. A quote is not a payment.</li>
              </ol>
            </details>
            <CustomerMediaGallery customerId={customerId} />
          </div>
        )}

        {tab === "sites" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3"><h3 className="text-xs font-bold uppercase text-muted-foreground">Sites</h3><Button size="sm" onClick={() => setCustomerForm({ autoAddSite: true })}><Plus className="mr-1 h-3.5 w-3.5" />Add site</Button></div>
            {sites.length > 1 && <label className="block text-xs font-semibold">Select site<select className="mt-1 block w-full rounded-md border border-input bg-card p-2 text-sm" value={selectedSite?.id} onChange={(event) => setSelectedSiteId(event.target.value)}>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>}
            {(selectedSite ? [selectedSite] : []).map((site) => {
              const siteAreas = db.areas.filter((row) => row.site_id === site.id && !row.is_archived);
              return <section key={site.id} className="rounded-lg border border-border bg-background p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><p className="font-bold">{site.name}</p><p className="text-xs text-muted-foreground">{site.locality || site.city || site.address || "Location pending"} · {siteAreas.length} Area(s)</p></div>
                  <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setCustomerForm({ expandSiteId: site.id })}>Edit site</Button><Button size="sm" variant="outline" onClick={() => setCreateWorkRequiredSiteId(site.id)}><Plus className="mr-1 h-3 w-3" />Work Required</Button></div>
                </div>
                <React.Suspense fallback={<p className="mt-3 text-xs text-muted-foreground">Loading Site workflows…</p>}>
                  <SiteExecutionWorkspace key={`customer-site-workspace-${site.id}`} siteId={site.id} embedded />
                </React.Suspense>
              </section>;
            })}
            {!sites.length && <EmptyState title="No sites" description="Add a Customer Site first." />}
          </div>
        )}

        {tab === "tasks" && (
          <RecordList
            action={<Button size="sm" variant="outline" onClick={() => openCreateDialog({ kind: "task", customerId })}><Plus className="mr-1 h-3 w-3" />Add task</Button>}
            empty="No Customer tasks."
            rows={tasks.map((task) => ({
              id: task.id,
              title: task.title,
              detail: `Due ${relativeDay(task.due_date)} · ${staffNameForId(db, task.assigned_staff_id)}`,
              status: taskStatusStyle(task.status),
              onOpen: () => openDetail("task", task.id),
            }))}
          />
        )}

        {tab === "quotations" && (
          <RecordList
            action={<div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => openCreateDialog({ kind: "quotation", customerId, quotationGrouping: "work" })}><Plus className="mr-1 h-3 w-3" />Work wise quotation</Button>
              <Button size="sm" variant="outline" onClick={() => openCreateDialog({ kind: "quotation", customerId, quotationGrouping: "area" })}><Plus className="mr-1 h-3 w-3" />Add quotation Area/room wise</Button>
            </div>}
            empty="No Customer quotations."
            rows={quotations.map((quotation) => ({
              id: quotation.id,
              title: `${quotation.quotation_no} · ${quotation.title}`,
              detail: `${formatINR(quotation.total_amount)} · valid ${relativeDay(quotation.valid_until)}`,
              status: quotationStatusStyle(quotation.status),
              onOpen: () => openDetail("quotation", quotation.id),
            }))}
          />
        )}

        {tab === "payments" && (
          <RecordList
            action={<Button size="sm" variant="outline" onClick={() => openActionDialog("record-payment", customerId)}><Plus className="mr-1 h-3 w-3" />Add collection milestone</Button>}
            empty="No Customer payment milestones."
            rows={payments.map((payment) => ({
              id: payment.id,
              title: `${formatINR(payment.amount)} · ${payment.milestone_label || "Payment"}`,
              detail: `Due ${relativeDay(payment.due_date)} · ${payment.mode}`,
              status: paymentStatusStyle(payment.status),
              onOpen: () => openDetail("payment", payment.id),
            }))}
          />
        )}

        {tab === "invoices" && (
          <RecordList
            empty="No Customer invoices. Issue/open the invoice from its collection milestone so receipts remain auditable."
            rows={invoices.map((invoice) => ({
              id: invoice.id,
              title: `${invoice.invoice_no} · ${invoice.title}`,
              detail: `Due ${relativeDay(invoice.due_date)} · balance ${formatINR(invoice.balance_amount)}`,
              status: invoiceStatusStyle(invoice.status),
              onOpen: () => openDetail("invoice", invoice.id),
            }))}
          />
        )}

        {tab === "advances" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><MetricCard label="Advance milestones" value={advances.length} tone="primary" /><MetricCard label="Received advances" value={formatINRShort(advanceReceived)} tone="success" /><MetricCard label="Open advance" value={formatINRShort(Math.max(0, advances.reduce((sum, row) => sum + row.amount, 0) - advanceReceived))} tone="warning" /></div>
            <div className="flex justify-end"><Button size="sm" onClick={() => setAdvanceDialogOpen(true)}><Plus className="mr-1 h-3.5 w-3.5" />Add advance</Button></div>
            <RecordList empty="No Customer advances." rows={advances.map((payment) => ({ id: payment.id, title: `${formatINR(payment.amount)} · ${payment.milestone_label || "Advance"}`, detail: `Due ${relativeDay(payment.due_date)}`, status: paymentStatusStyle(payment.status), onOpen: () => openDetail("payment", payment.id) }))} />
          </div>
        )}

        {tab === "liabilities" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><MetricCard label="Vendor bills unpaid" value={formatINRShort(vendorLiability)} tone="destructive" /><MetricCard label="Contractor cost incurred" value={formatINRShort(contractorIncurred)} tone="warning" /><MetricCard label="Pending contractor approvals" value={contractorApprovals.length} tone="primary" /></div>
            <RecordList empty="No unpaid vendor bills for this Customer." rows={vendorBills.map((bill) => ({ id: bill.id, title: `${bill.bill_no} · ${bill.vendor_name}`, detail: `${bill.po_no || "PO"} · due ${relativeDay(bill.due_date)}`, onOpen: () => openDetail("vendorBill", bill.id) }))} />
            <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => setActiveModule("financeDesk")}>Open Finance</Button></div>
          </div>
        )}

        {tab === "visits" && (
          <RecordList
            action={<Button size="sm" variant="outline" onClick={() => openCreateDialog({ kind: "visit", customerId })}><Plus className="mr-1 h-3 w-3" />Add visit</Button>}
            empty="No Customer visits."
            rows={visits.map((visit) => ({ id: visit.id, title: `${visit.visit_type.replaceAll("_", " ")} · ${visit.location_name}`, detail: `${formatDate(visit.scheduled_at)} · ${visit.assignee_type === "contractor" ? (visit.contractor_name || "Contractor") : staffNameForId(db, visit.assigned_staff_id)}`, status: { label: visit.status, className: "bg-muted text-muted-foreground border-border" }, onOpen: () => openDetail("visit", visit.id) }))}
          />
        )}

        {tab === "history" && <CustomerHistoryView customerId={customerId} entries={historyEntries} />}

        {tab === "files" && (
          <div className="space-y-4">
            <EntityFilesCard entityType="customer" entityId={customerId} title="Customer documents" manage showEmpty />
            <section><h3 className="mb-2 text-xs font-bold uppercase text-muted-foreground">Reference media & catalogues ({references.length})</h3>{references.length ? <div className="space-y-1">{references.map((row) => <div key={row.id} className="rounded border border-border p-2 text-xs"><p className="font-semibold">{row.entity_label || row.resource_type.replaceAll("_", " ")}</p><p className="text-muted-foreground">{row.resource_type.replaceAll("_", " ")} · {row.purpose.replaceAll("_", " ")} · {row.status}</p></div>)}</div> : <p className="text-xs text-muted-foreground">No linked reference media.</p>}</section>
            <section><h3 className="mb-2 text-xs font-bold uppercase text-muted-foreground">Linked workflow files & proofs ({relatedWorkflowFiles.length})</h3>{relatedWorkflowFiles.length ? <div className="space-y-1">{relatedWorkflowFiles.map((row) => <div key={row.id} className="rounded border border-border p-2 text-xs"><p className="font-semibold">{row.entity_type.replaceAll("_", " ")} proof / file</p><p className="text-muted-foreground">Attachment {row.file_asset_id}</p></div>)}</div> : <p className="text-xs text-muted-foreground">No files or proofs on related work yet.</p>}</section>
          </div>
        )}
      </div>

      <CustomerSitesDialog editId={customerId} open={Boolean(customerForm)} autoAddSite={customerForm?.autoAddSite} expandSiteId={customerForm?.expandSiteId} onClose={() => setCustomerForm(null)} />
      {createWorkRequiredSiteId && (() => {
        const site = sites.find((row) => row.id === createWorkRequiredSiteId);
        return site ? <WorkRequiredCreateDialog open customerId={customerId} site={site} onOpenChange={(open) => !open && setCreateWorkRequiredSiteId(null)} onCreated={(id) => setCaptureWorkRequiredId(id)} /> : null;
      })()}
      {captureWorkRequiredId && (() => {
        const work = workRequired.find((row) => row.id === captureWorkRequiredId);
        const site = work?.site_id ? sites.find((row) => row.id === work.site_id) : undefined;
        return work && site ? <CustomerWorkCaptureDialog workRequired={work} site={site} areas={db.areas.filter((row) => row.site_id === site.id)} onClose={() => setCaptureWorkRequiredId(null)} /> : null;
      })()}
      <RecordPaymentDialog open={advanceDialogOpen} onOpenChange={setAdvanceDialogOpen} customerId={customerId} defaultIsAdvance />
    </div>
  );
}

type ListRow = {
  id: string;
  title: string;
  detail?: string;
  status?: { label: string; className: string };
  onOpen?: () => void;
};

function RecordList({ rows, empty, action }: { rows: ListRow[]; empty: string; action?: React.ReactNode }) {
  return <div className="space-y-2">{action && <div className="flex justify-end">{action}</div>}{rows.length ? rows.map((row) => <button key={row.id} type="button" onClick={row.onOpen} className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2 text-left hover:bg-accent/20"><div className="min-w-0"><p className="truncate text-sm font-medium">{row.title}</p>{row.detail && <p className="mt-0.5 text-[11px] text-muted-foreground">{row.detail}</p>}</div>{row.status && <StatusBadge label={row.status.label} className={row.status.className} />}</button>) : <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">{empty}</p>}</div>;
}

function CustomerHistoryView({ customerId, entries }: { customerId: string; entries: CustomerHistoryEntry[] }) {
  const db = useRDashStore((state) => state.db);
  const openThreadFor = useRDashStore((state) => state.openThreadFor);
  const addThreadReply = useRDashStore((state) => state.addThreadReply);
  const currentUser = useRDashStore((state) => state.currentUser);
  const [note, setNote] = React.useState("");
  const customer = db.customers.find((row) => row.id === customerId);
  if (!customer) return null;
  const groups = new Map<string, CustomerHistoryEntry[]>();
  for (const entry of entries) {
    const date = indiaBusinessDate(entry.ts);
    groups.set(date, [...(groups.get(date) || []), entry]);
  }

  const saveNote = () => {
    const body = note.trim();
    if (!body) return;
    try {
      const actor = currentUser();
      const threadId = openThreadFor("generic", customerId, `${customer.name} · Customer notes`, [actor.name]);
      addThreadReply(threadId, { author: actor.name, role: actor.role, body, kind: "comment" });
      setNote("");
      toast.success("Customer note added");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Customer note could not be added.");
    }
  };

  return <div className="space-y-3">
    <section className="rounded-lg border border-border bg-background p-3">
      <label htmlFor={`customer-note-${customerId}`} className="text-xs font-bold">Add internal note</label>
      <p className="mt-0.5 text-[10px] text-muted-foreground">Keep team decisions and customer context beside the business history.</p>
      <Textarea id={`customer-note-${customerId}`} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Write a note for the team…" className="mt-2 min-h-20 text-sm" />
      <div className="mt-2 flex justify-end"><Button size="sm" disabled={!note.trim()} onClick={saveNote}><Send className="mr-1 h-3.5 w-3.5" />Add note</Button></div>
    </section>
    {[...groups.entries()].map(([date, rows]) => <section key={date}><p className="mb-1 text-[10px] font-bold uppercase text-muted-foreground">{date}</p><div className="space-y-1">{rows.map((entry) => <div key={entry.id} className="rounded-md border border-border bg-background px-2.5 py-2"><div className="flex items-center justify-between gap-2"><p className="truncate text-xs font-semibold">{entry.title}</p><span className="text-[10px] uppercase text-muted-foreground">{entry.kind}</span></div>{entry.detail && <p className="mt-0.5 whitespace-pre-wrap text-[10px] text-muted-foreground">{entry.detail}</p>}</div>)}</div></section>)}
    {!entries.length && <EmptyState title="No history yet" description="Customer business events and team notes will appear here." />}
  </div>;
}
