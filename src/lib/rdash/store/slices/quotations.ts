export function nextQuotationNo(
    quotations: Array<Pick<Quotation, "quotation_no" | "created_at">>,
    createdAt: string,
    referenceName: string,
): string {
    const businessDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date(createdAt));
    const [year, month, day] = businessDate.split("-");
    const dateCode = `${day}-${month}-${year.slice(-2)}`;
    const reference = referenceName
        .trim()
        .split(/\s+/)
        .map((part) => part.replace(/[^a-z0-9]/gi, ""))
        .find(Boolean) || "Site";
    const displayReference = `${reference.charAt(0).toUpperCase()}${reference.slice(1)}`;
    const serialPattern = new RegExp(`^Q-${dateCode.replace(/-/g, "\\-")}-[^-]+-(\\d{4})(?:-R.*)?$`, "i");
    const nextSerial = quotations.reduce((highest, quotation) => {
        const match = quotation.quotation_no.match(serialPattern);
        return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0) + 1;
    return `Q-${dateCode}-${displayReference}-${String(nextSerial).padStart(4, "0")}`;
}
/**
 * Quotations slice — quotation master records, items, milestones, acceptance,
 * revision-with-holds, contractor-bidding reopening, and WorkOrder job updates.
 *
 * Phase 3j moved the 12 quotations actions out of store.ts in 4 groups:
 *   Group 1: 8 actions (updateQuotation, addQuotation, addQuotationItem,
 *            updateQuotationItem, removeQuotationItem, addQuotationMilestone,
 *            updateQuotationMilestone, removeQuotationMilestone)
 *   Group 2: reviseQuotationWithHolds
 *   Group 3: reopenJobForBidding
 *   Group 4: acceptQuotationForBidding + updateJob
 *
 * The shared helpers `coverageAcceptedValue` and `quotationAcceptanceWarnings`
 * (used by both this slice and by the inline store.ts UI action
 * `quotationAcceptanceWarnings`) were moved to `../quotations-helpers` so both
 * call sites share a single implementation. The remaining quotation-only
 * helpers (`assertQuotationEditable`, `assertQuotationStatusTransition`,
 * `quotationWorkRequiredIds`, `primaryWorkRequiredId`,
 * `upsertQuotationFollowup`) live here as module-scope helpers.
 */
import type {
    Quotation, QuotationItem, WorkOrder, Followup, WorkRequired,
} from "../../types";
import type { QuotationsState } from "../types";
import { activeStaffIdForRole } from "../../staff-directory";
import type { StoreContext } from "../context";
import { assertRole, genId, nowIso, today, userForRole, addDays } from "../helpers";
import { assertQuotationRelations, assertWorkOrderRelations } from "../../business-rules";
import { cascadeDelete } from "../../integrity/cascade";
import { advanceSitesStage } from "../../site-lifecycle";
import { findOpenLinkedFollowup } from "../finance-helpers";
import { acceptedScopeOverlapsCoverage, canPermanentlyDeleteQuotation, coverageAcceptedValue, quotationAcceptanceWarnings, resolveQuotationDefaults, unallocatedQuotationLines } from "../quotations-helpers";
import { areaChipQuantity, groupedQuotationScopeLines, itemOptionPairs, workRequiredTitleFromSelection } from "../../work-types";
import { quotationLineAmount, quotationTotals } from "../../quotation-extra-columns";
import {
    assertWorkOrderStatusTransition,
    workRequiredStatusAfterQuotationAcceptance,
    workRequiredStatusAfterQuotationChange,
    workRequiredStatusAfterWorkOrderChange,
    workRequiredStatusForQuotationRevision,
} from "../../work-required-lifecycle";

function assertQuotationEditable(quotation: Quotation, action: string) {
    if (quotation.status !== "draft")
        throw new Error(`${quotation.quotation_no} is locked because it is ${quotation.status}. Create a revision before you ${action}.`);
}
function assertQuotationStatusTransition(before: Quotation, nextStatus: Quotation["status"]) {
    if (nextStatus === before.status)
        return;
    if (nextStatus === "accepted")
        throw new Error("Use the acceptance dialog to choose scope and acknowledge any commercial warnings.");
    const allowed: Record<Quotation["status"], Quotation["status"][]> = {
        draft: ["sent", "rejected", "expired"],
        sent: ["rejected", "expired"],
        accepted: [],
        rejected: [],
        expired: [],
        cancelled: [],
    };
    if (!allowed[before.status].includes(nextStatus))
        throw new Error(`${before.quotation_no} cannot move from ${before.status} to ${nextStatus}. Create a revision for commercial changes.`);
}
function quotationWorkRequiredIds(quotation: Quotation): string[] {
    return quotation.coverage.map((coverage: any) => coverage.work_required_id);
}
function primaryWorkRequiredId(quotation: Quotation): string | undefined {
    return quotationWorkRequiredIds(quotation)[0];
}
function upsertQuotationFollowup(state: any, quotation: Quotation) {
    const dueDate = addDays(today(), 3);
    const existing = findOpenLinkedFollowup(state.db, {
        quotation_id: quotation.id,
        customer_id: quotation.customer_id,
        work_required_id: primaryWorkRequiredId(quotation),
        followup_type: "quotation",
    });
    const patch: Partial<Followup> = {
        customer_id: quotation.customer_id,
        work_required_id: primaryWorkRequiredId(quotation),
        quotation_id: quotation.id,
        title: `Follow up quotation · ${quotation.quotation_no}`,
        notes: `Auto-created after quotation was sent. Customer: ${quotation.customer_name || "Customer"}.`,
        status: "pending",
        priority: "high",
        due_date: dueDate,
        due_at: new Date(`${dueDate}T09:00:00`).toISOString(),
        assigned_staff_id: activeStaffIdForRole(state.db, "Owner"),
        followup_type: "quotation",
    };
    if (existing) {
        state.updateFollowup(existing.id, patch);
        return existing.id;
    }
    return state.addFollowup({ ...patch, notes_history: [] });
}

function syncQuotationLineScope(db: any, quotation: Quotation, line: QuotationItem, changedAt: string) {
    if (line.area_chips === undefined || !line.work_required_id)
        return { workRequired: db.workRequired, coverage: quotation.coverage };
    const work = db.workRequired.find((row: WorkRequired) => row.id === line.work_required_id);
    if (!work)
        throw new Error("The linked Work Required no longer exists.");
    if (!quotation.site_id || work.site_id !== quotation.site_id)
        throw new Error("The quotation and Work Required must use the same Site.");

    const chips = line.area_chips.filter((chip) => chip.area_id);
    const areas = chips.map((chip) => {
        const area = db.areas.find((row: any) => row.id === chip.area_id && !row.is_archived);
        if (!area || area.site_id !== quotation.site_id)
            throw new Error(`Area "${chip.area_name || chip.area_id}" is not available on this Site.`);
        return { chip, area };
    });
    const nextPairs = itemOptionPairs(line);
    const pairKey = (pair: { subcategory_id?: string; work_type_id?: string }) => `${pair.subcategory_id || ""}::${pair.work_type_id || ""}`;
    const nextPairKeys = new Set(nextPairs.map(pairKey));
    const sameScope = (candidate: QuotationItem, areaId: string) => {
        const candidateKeys = itemOptionPairs(candidate).map(pairKey);
        return candidate.area_id === areaId && candidateKeys.length === nextPairKeys.size && candidateKeys.every((key) => nextPairKeys.has(key));
    };
    const structuredItems = [...(work.structured_items || [])];

    for (const { chip, area } of areas) {
        const quantity = Math.max(0, Number(chip.quantity) || 0);
        const index = structuredItems.findIndex((candidate) => sameScope(candidate, area.id));
        const current = index >= 0 ? structuredItems[index] : undefined;
        const synced: QuotationItem = {
            ...line,
            ...(current || {}),
            id: current?.id || `req-line-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
            title: `${area.name} · ${line.title}`,
            work_required_id: work.id,
            site_id: work.site_id,
            area_id: area.id,
            area_name: area.name,
            area_chips: undefined,
            category_id: line.category_id,
            subcategory_id: line.subcategory_id,
            work_type_id: line.work_type_id,
            option_pairs: line.option_pairs,
            unit_id: line.unit_id,
            unit_name: line.unit_name,
            quantity,
            rate: line.rate,
            amount: Math.round(quantity * line.rate * 100) / 100,
            source_kind: current?.source_kind || "quotation",
            source_item_id: current?.source_item_id || line.id,
        };
        if (index >= 0)
            structuredItems[index] = synced;
        else
            structuredItems.push(synced);
    }

    const addedAreaIds = areas.map(({ area }) => area.id);
    const workSubcategoryIds = [...new Set([...(work.work_subcategory_ids || []), ...nextPairs.map((pair) => pair.subcategory_id).filter((id): id is string => Boolean(id))])];
    const workTypeIds = [...new Set([...(work.work_type_ids || []), ...nextPairs.map((pair) => pair.work_type_id).filter((id): id is string => Boolean(id))])];
    return {
        workRequired: db.workRequired.map((row: WorkRequired) => row.id === work.id
            ? {
                ...row,
                area_ids: [...new Set([...(row.area_ids || []), ...addedAreaIds])],
                work_subcategory_ids: workSubcategoryIds,
                work_type_ids: workTypeIds,
                title: workRequiredTitleFromSelection(db.master.workSubcategories, workSubcategoryIds, workTypeIds) || row.title,
                structured_items: structuredItems,
                updated_at: changedAt,
            }
            : row),
        coverage: quotation.coverage.map((entry) => entry.work_required_id === work.id
            ? { ...entry, area_ids: [...new Set([...(entry.area_ids || []), ...addedAreaIds])] }
            : entry),
    };
}

export function createQuotationsSlice(ctx: StoreContext): QuotationsState {
    const { commitState, get } = ctx;

    return {
        updateQuotation: (id, patch) => {
            assertRole(get().currentUser().role, ["Owner", "Operations Manager"], "update quotations");
            const actor = get().currentUser();
            const before = get().db.quotations.find((quotation: any) => quotation.id === id);
            if (!before)
                throw new Error("Quotation not found.");
            const commercialKeys = Object.keys(patch).filter((key: any) => key !== "status" && key !== "updated_at");
            if (commercialKeys.length)
                assertQuotationEditable(before, "change commercial details");
            if (patch.status)
                assertQuotationStatusTransition(before, patch.status);
            // C: enforce discount-approval policy on every update. If the new
            //    discount % crosses the active policy threshold, mark the quote
            //    as pending approval (even if it was approved before — the policy
            //    re-evaluates on every change). Clearing the discount back under
            //    threshold also clears the hold automatically.
            let discountPatch: Partial<Quotation> = {};
            if (patch.discount_pct !== undefined) {
                const nextDiscount = patch.discount_pct;
                const policy = get().requiresApproval("quotation_discount", nextDiscount);
                if (policy) {
                    discountPatch = {
                        pending_approval: true,
                        approval_reason: `Discount of ${nextDiscount}% exceeds the ${policy.name} threshold (${policy.operator} ${policy.threshold}%).`,
                    };
                }
                else {
                    discountPatch = {
                        pending_approval: false,
                        approval_reason: undefined,
                    };
                }
            }
            const canonicalLines = patch.scope_lines ?? patch.items ?? before.scope_lines;
            const totalsPatch = patch.scope_lines || patch.items ? quotationTotals(canonicalLines) : {};
            const effectivePatch: Partial<Quotation> = { ...patch, ...discountPatch, ...totalsPatch };
            const candidate = {
                ...before,
                ...effectivePatch,
                coverage: patch.coverage || before.coverage,
                scope_lines: canonicalLines,
                items: canonicalLines,
            };
            assertQuotationRelations(get().db, candidate, "Quotation");
            const threadId = before.thread_id ||
                get().openThreadFor("quotation", id, `${before.quotation_no} · ${before.title}`, [actor.name, before.customer_name || "Customer"]);
            const nextQuotationStatus = patch.status;
            const changedAt = nowIso();
            commitState((s: any) => ({
                db: {
                    ...s.db,
                    quotations: s.db.quotations.map((quote: any) => quote.id === id
                        ? {
                            ...quote,
                            ...effectivePatch,
                            coverage: patch.coverage || quote.coverage,
                            scope_lines: canonicalLines,
                            items: canonicalLines,
                            thread_id: quote.thread_id || threadId,
                            updated_at: changedAt,
                        }
                        : quote),
                    workRequired: nextQuotationStatus
                        ? s.db.workRequired.map((work: any) => before.coverage.some((coverage: any) => coverage.work_required_id === work.id)
                            ? {
                                ...work,
                                status: workRequiredStatusAfterQuotationChange(s.db, work, id, nextQuotationStatus),
                                updated_at: changedAt,
                            }
                            : work)
                        : s.db.workRequired,
                    // Site stage: a sent quotation moves the Site past planning (customer-level quotes have no Site).
                    sites: advanceSitesStage(s.db.sites, before.site_id, nextQuotationStatus === "sent" ? "quoted" : undefined, changedAt),
                },
            }));
            const changes: string[] = [];
            if (patch.status && patch.status !== before.status)
                changes.push(`status changed from ${before.status} to ${patch.status}`);
            if (patch.valid_until && patch.valid_until !== before.valid_until)
                changes.push(`valid until changed from ${before.valid_until} to ${patch.valid_until}`);
            if (patch.discount_pct !== undefined && patch.discount_pct !== (before.discount_pct ?? 0))
                changes.push(`discount % changed from ${before.discount_pct ?? 0} to ${patch.discount_pct}`);
            if (commercialKeys.length)
                changes.push("commercial draft updated");
            if (changes.length) {
                get().addThreadReply(threadId, {
                    author: actor.name,
                    role: actor.role,
                    body: `Quotation updated: ${changes.join("; ")}.`,
                    kind: patch.status === "sent" || patch.status === "rejected"
                        ? "decision"
                        : "comment",
                });
            }
            const quotation = get().db.quotations.find((row: any) => row.id === id);
            if (before.status !== "sent" && quotation?.status === "sent") {
                const followupId = upsertQuotationFollowup(get(), quotation);
                get().addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: `Quotation sent. Follow-up ${followupId} scheduled for ${addDays(today(), 3)}.`,
                    kind: "system",
                });
                // E: fire automation for quotation_sent.
                get().fireAutomation("quotation_sent", {
                    quotationId: quotation.id,
                    quotationNo: quotation.quotation_no,
                    customerId: quotation.customer_id,
                    amount: quotation.total_amount,
                });
            }
        },
        deleteQuotation: (id, reason) => {
            assertRole(get().currentUser().role, ["Owner", "Operations Manager"], "delete quotations");
            const state = get();
            const actor = state.currentUser();
            const before = state.db.quotations.find((quotation: any) => quotation.id === id);
            if (!before)
                throw new Error("Quotation not found.");
            if (!canPermanentlyDeleteQuotation(before))
                throw new Error("Only an original Draft quotation can be permanently deleted. Commercial history and revisions must be retained.");
            if (state.db.quotations.some((quotation: any) => quotation.parent_quotation_id === id))
                throw new Error("A quotation with a revision history cannot be permanently deleted.");
            if (state.db.acceptedScopes.some((scope: any) => scope.quotation_id === id))
                throw new Error("A quotation with accepted scope history cannot be permanently deleted.");

            const deleted = cascadeDelete(state.db, "quotations", id);
            if (!deleted.result.success)
                throw new Error(deleted.result.blocked[0]?.reason || "Quotation could not be deleted safely.");

            const changedAt = nowIso();
            const nextDb = {
                ...deleted.db,
                workRequired: deleted.db.workRequired.map((work: any) => before.coverage.some((coverage: any) => coverage.work_required_id === work.id)
                    ? { ...work, status: workRequiredStatusAfterQuotationChange(deleted.db, work, id, "cancelled"), updated_at: changedAt }
                    : work),
            };
            commitState(() => ({ db: nextDb }));
            get().logAudit({
                actor: actor.name,
                actor_role: actor.role,
                action: `Deleted draft quotation ${before.quotation_no}`,
                entity_type: "quotation",
                entity_id: id,
                entity_label: before.quotation_no,
                kind: "delete",
                reason,
            });
        },
        addQuotation: (q) => {
            const hasSiteOrCoverage = Boolean(q.site_id) || Boolean(q.coverage?.length);
            if (!hasSiteOrCoverage) {
                const state = get();
                const customerId = q.customer_id || "";
                const customer = state.db.customers.find((row: any) => row.id === customerId);
                if (!customerId || !customer) {
                    throw new Error("Quotation requires a valid Customer.");
                }
                if (q.status && q.status !== "draft") {
                    throw new Error("New quotations must start as Draft. Use the quotation workflow to send or accept them.");
                }

                const starterItems: QuotationItem[] = q.scope_lines?.length
                    ? q.scope_lines
                    : (q.items || []);
                assertQuotationRelations(state.db, {
                    customer_id: customerId,
                    site_id: "",
                    coverage: [],
                    scope_lines: starterItems,
                    items: starterItems,
                }, "Quotation");

                const id = genId("quot");
                const now = nowIso();
                const designer = userForRole(state.db, "Designer");
                const customerName = customer.name || "Customer";
                const quoteNo = nextQuotationNo(state.db.quotations, now, customerName);
                const defaults = resolveQuotationDefaults(state.db);
                const validUntil = q.valid_until || defaults.valid_until;
                const paymentTerms = q.payment_terms && q.payment_terms.length
                    ? q.payment_terms
                    : defaults.payment_terms;
                const subtotal = q.subtotal != null
                    ? q.subtotal
                    : starterItems.reduce((sum: number, item: QuotationItem) => sum + item.amount, 0);
                const taxAmount = q.tax_amount != null
                    ? q.tax_amount
                    : Math.round(starterItems.reduce((sum: number, item: QuotationItem) => sum + (item.amount * (item.tax_rate || 0)) / 100, 0) * 100) / 100;
                const totalAmount = q.total_amount != null ? q.total_amount : subtotal + taxAmount;

                const discountPct = q.discount_pct ?? 0;
                let pendingApproval = false;
                let approvalReason: string | undefined;
                if (discountPct > 0) {
                    const policy = state.requiresApproval("quotation_discount", discountPct);
                    if (policy) {
                        pendingApproval = true;
                        approvalReason = `Discount of ${discountPct}% exceeds the ${policy.name} threshold (${policy.operator} ${policy.threshold}%).`;
                    }
                }

                const threadId = state.openThreadFor(
                    "quotation",
                    id,
                    `${quoteNo} · ${q.title || "New quotation"}`,
                    [designer.name, customerName],
                );
                const quotation: Quotation = {
                    id,
                    quotation_no: quoteNo,
                    customer_id: customerId,
                    customer_name: customerName,
                    site_id: "",
                    title: q.title || `${customerName} · Quotation`,
                    grouping: q.grouping || "work",
                    status: "draft",
                    revision_no: 0,
                    valid_until: validUntil,
                    validity_days: defaults.validity_days,
                    subtotal,
                    tax_amount: taxAmount,
                    total_amount: totalAmount,
                    payment_terms: paymentTerms,
                    commercial_terms: q.commercial_terms,
                    terms_and_conditions: defaults.terms_and_conditions,
                    tax_config: defaults.tax_config,
                    discount_pct: discountPct,
                    pending_approval: pendingApproval,
                    approval_reason: approvalReason,
                    coverage: [],
                    scope_lines: starterItems,
                    extra_columns: q.extra_columns || [],
                    items: starterItems,
                    thread_id: threadId,
                    work_order_ids: [],
                    created_at: now,
                    updated_at: now,
                };

                commitState((current: any) => ({
                    db: {
                        ...current.db,
                        quotations: [quotation, ...current.db.quotations],
                    },
                }));

                state.addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: "Customer-level quotation draft created without a Site. Site and Work Required can be linked later when the project location/scope is known.",
                    kind: "system",
                });
                if (defaults.payment_terms.length) {
                    state.addThreadReply(threadId, {
                        author: "System",
                        role: "Automation",
                        body: `Payment milestones seeded from default template (${defaults.payment_terms.length} milestones totalling ${defaults.payment_terms.reduce((n: number, term: any) => n + term.percentage, 0)}%).`,
                        kind: "system",
                    });
                }
                if (defaults.terms_and_conditions) {
                    state.addThreadReply(threadId, {
                        author: "System",
                        role: "Automation",
                        body: `Commercial terms applied from ${state.db.commercialTerms.filter((term: any) => term.enabled).length} active clause(s).`,
                        kind: "system",
                    });
                }
                if (pendingApproval) {
                    state.addThreadReply(threadId, {
                        author: "System",
                        role: "Automation",
                        body: `⚠ ${approvalReason} Owner approval required before sending.`,
                        kind: "alert",
                    });
                }

                state.logAudit({
                    actor: designer.name,
                    actor_role: designer.role,
                    action: `Created customer-level quotation ${quoteNo} for ${customerName}${pendingApproval ? " (held for discount approval)" : ""}`,
                    entity_type: "quotation",
                    entity_id: id,
                    entity_label: quoteNo,
                    kind: "create",
                });
                state.fireAutomation("quotation_created", {
                    quotationId: id,
                    quotationNo: quoteNo,
                    customerId,
                    siteId: "",
                    amount: totalAmount,
                    discountPct,
                });
                return id;
            }

            const state = get();
            const designer = userForRole(state.db, "Designer");
            const id = genId("quot");
            const now = nowIso();
            const customer = q.customer_id
                ? state.db.customers.find((p: any) => p.id === q.customer_id)
                : undefined;
            const customerName = customer?.name || "Customer";
            const siteId = q.site_id || "";
            const explicitCoverage = q.coverage || [];
            if (!q.customer_id || !siteId || explicitCoverage.length === 0) {
                throw new Error("Quotation requires a Customer, Site, and at least one covered Work Required.");
            }
            assertQuotationRelations(state.db, {
                customer_id: q.customer_id,
                site_id: siteId,
                coverage: explicitCoverage,
                scope_lines: q.scope_lines || [],
                items: q.items,
            }, "Quotation");
            const site = state.db.sites.find((row: any) => row.id === siteId && row.customer_id === q.customer_id)!;
            const quoteNo = nextQuotationNo(state.db.quotations, now, site.name || customerName);
            const coverage = explicitCoverage.filter((entry: any) => {
                const work = state.db.workRequired.find((row: any) => row.id === entry.work_required_id);
                return Boolean(work && work.customer_id === q.customer_id && work.site_id === siteId);
            });
            if (coverage.length !== explicitCoverage.length)
                throw new Error("Quotation coverage must use Work Required from the selected Customer and Site.");
            const coveredWork = coverage
                .map((entry: any) => state.db.workRequired.find((row: any) => row.id === entry.work_required_id))
                .filter((row): row is NonNullable<typeof row> => Boolean(row));
            const starterItems: QuotationItem[] = q.scope_lines?.length
                ? q.scope_lines
                // One line per covered Work Required decision (annotation F
                // shape): joined any-one-of title without area names, an area
                // chip per measured area, quantity = Σ chips. Alternatives
                // price once per area via the decision's primary item.
                : groupedQuotationScopeLines({
                    workSubcategories: state.db.master.workSubcategories,
                    areas: state.db.areas,
                    coveredWork,
                    coverage,
                    grouping: q.grouping,
                    newId: () => genId("qi"),
                }).map((item) => ({
                    ...item,
                    site_id: siteId,
                    source_kind: "quotation" as const,
                }));
            const subtotal = q.subtotal != null
                ? q.subtotal
                : starterItems.reduce((sum: any, item: any) => sum + item.amount, 0);
            const taxAmount = q.tax_amount != null
                ? q.tax_amount
                : Math.round(starterItems.reduce((sum: any, item: any) => sum + (item.amount * (item.tax_rate || 0)) / 100, 0) * 100) / 100;
            const totalAmount = q.total_amount != null ? q.total_amount : subtotal + taxAmount;
            const threadId = state.openThreadFor("quotation", id, `${quoteNo} · ${q.title || "New quotation"}`, [designer.name, customerName]);
            // A: Pull defaults from the active commercial masters. Caller-provided
            //    values still win — we only fill in the gaps the user didn't set.
            const defaults = resolveQuotationDefaults(state.db);
            const validUntil = q.valid_until || defaults.valid_until;
            const paymentTerms = q.payment_terms && q.payment_terms.length
                ? q.payment_terms
                : defaults.payment_terms;
            // C: discount-approval gate. If a discount % was supplied and the
            //    active policy says it needs owner approval, mark the quotation
            //    as held (pending_approval) and surface the reason.
            const discountPct = q.discount_pct ?? 0;
            let pendingApproval = false;
            let approvalReason: string | undefined;
            if (discountPct > 0) {
                const policy = state.requiresApproval("quotation_discount", discountPct);
                if (policy) {
                    pendingApproval = true;
                    approvalReason = `Discount of ${discountPct}% exceeds the ${policy.name} threshold (${policy.operator} ${policy.threshold}%).`;
                }
            }
            if (q.status && q.status !== "draft") {
                throw new Error("New quotations must start as Draft. Use the quotation workflow to send or accept them.");
            }
            const quotation: Quotation = {
                id,
                quotation_no: quoteNo,
                customer_id: q.customer_id || "",
                site_id: siteId,
                title: q.title || "New quotation",
                grouping: q.grouping || "work",
                status: "draft",
                revision_no: 0,
                valid_until: validUntil,
                validity_days: defaults.validity_days,
                subtotal,
                tax_amount: taxAmount,
                total_amount: totalAmount,
                payment_terms: paymentTerms,
                commercial_terms: q.commercial_terms,
                terms_and_conditions: defaults.terms_and_conditions,
                tax_config: defaults.tax_config,
                discount_pct: discountPct,
                pending_approval: pendingApproval,
                approval_reason: approvalReason,
                coverage,
                scope_lines: starterItems,
                extra_columns: q.extra_columns || [],
                items: starterItems,
                thread_id: threadId,
                work_order_ids: [],
                created_at: now,
                updated_at: now,
            };
            commitState((s: any) => ({
                db: {
                    ...s.db,
                    quotations: [quotation, ...s.db.quotations],
                    workRequired: s.db.workRequired.map((work: any) => coverage.some((entry: any) => entry.work_required_id === work.id)
                        ? { ...work, status: workRequiredStatusAfterQuotationChange(s.db, work, id, quotation.status), updated_at: now }
                        : work),
                },
            }));
            if (starterItems.length) {
                get().addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: `Quotation coverage created for ${coverage.length} work requirement(s) with ${starterItems.length} scoped line(s).`,
                    kind: "system",
                });
            }
            if (defaults.payment_terms.length) {
                get().addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: `Payment milestones seeded from default template (${defaults.payment_terms.length} milestones totalling ${defaults.payment_terms.reduce((n, t) => n + t.percentage, 0)}%).`,
                    kind: "system",
                });
            }
            if (defaults.terms_and_conditions) {
                get().addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: `Commercial terms applied from ${state.db.commercialTerms.filter((t: any) => t.enabled).length} active clause(s).`,
                    kind: "system",
                });
            }
            if (pendingApproval) {
                get().addThreadReply(threadId, {
                    author: "System",
                    role: "Automation",
                    body: `⚠ ${approvalReason} Owner approval required before sending.`,
                    kind: "alert",
                });
            }
            get().logAudit({
                actor: designer.name,
                actor_role: designer.role,
                action: `Created quotation ${quoteNo} for ${customerName}${pendingApproval ? " (held for discount approval)" : ""}`,
                entity_type: "quotation",
                entity_id: id,
                entity_label: quoteNo,
                kind: "create",
            });
            // E: fire automation for quotation_created.
            get().fireAutomation("quotation_created", {
                quotationId: id,
                quotationNo: quoteNo,
                customerId: q.customer_id,
                siteId,
                amount: totalAmount,
                discountPct,
            });
            return id;
        },
        addQuotationItem: (quotationId, item) => {
            const db = get().db;
            const quotation = db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "add a quotation line");
            // A catalogued work type is business scope, not a quotation-only
            // note. Attach it to one of this quotation's covered Work Required
            // records so Customer Edit, measurement and execution all read the
            // same updated selection immediately.
            let targetWork: WorkRequired | undefined;
            const addedPair = item.subcategory_id && item.work_type_id
                ? { subcategoryId: item.subcategory_id, workTypeId: item.work_type_id }
                : undefined;
            if (addedPair) {
                const coveredWork = quotation.coverage
                    .map((coverage: any) => db.workRequired.find((work: WorkRequired) => work.id === coverage.work_required_id))
                    .filter((work: WorkRequired | undefined): work is WorkRequired => Boolean(work));
                targetWork = item.work_required_id
                    ? coveredWork.find((work: WorkRequired) => work.id === item.work_required_id)
                    : coveredWork.find((work: WorkRequired) => (work.work_subcategory_ids || []).includes(addedPair.subcategoryId)
                        && (work.work_type_ids || []).includes(addedPair.workTypeId))
                        || coveredWork.find((work: WorkRequired) => (work.work_subcategory_ids || []).includes(addedPair.subcategoryId))
                        || coveredWork[0];
                if (!targetWork) {
                    throw new Error("Link this quotation to Site Work Required before adding a work type.");
                }
            }
            const quantity = item.quantity ?? 1;
            const rate = item.rate ?? 0;
            const newItem: QuotationItem = {
                id: `qi-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                title: item.title || "New line item",
                description: item.description,
                article_id: item.article_id,
                category_id: item.category_id,
                // Catalog pair passthrough: the editor's "opted work types not
                // in this quotation" rows add back a (subcategory · work type)
                // line — itemOptionPairs falls back to these fields, so the
                // pair renders/prices like any captured single-pair line.
                subcategory_id: item.subcategory_id,
                work_type_id: item.work_type_id,
                option_pairs: item.option_pairs,
                work_required_id: targetWork?.id || item.work_required_id,
                site_id: item.site_id || quotation.site_id,
                area_id: item.area_id,
                site_name: item.site_name,
                area_name: item.area_name,
                area_chips: item.area_chips,
                drawing_id: item.drawing_id,
                quantity,
                unit_id: item.unit_id,
                unit_name: item.unit_name,
                rate,
                amount: Math.round(quantity * rate * 100) / 100,
                extra_amounts: item.extra_amounts,
                tax_rate: item.tax_rate,
                status: "active",
                source_kind: "quotation",
                source_item_id: item.source_item_id,
            };
            newItem.amount = quotationLineAmount(newItem);
            const scopeLines = [...quotation.scope_lines];
            const matchingAreaIndex = quotation.grouping === "area" && newItem.area_id
                ? scopeLines.reduce((last, line, index) => (line.area_id || line.area_chips?.[0]?.area_id) === newItem.area_id ? index : last, -1)
                : -1;
            scopeLines.splice(matchingAreaIndex >= 0 ? matchingAreaIndex + 1 : scopeLines.length, 0, newItem);
            const totals = quotationTotals(scopeLines);
            const changedAt = nowIso();
            let nextWorkRequired = targetWork && addedPair
                ? db.workRequired.map((work: WorkRequired) => {
                    if (work.id !== targetWork.id)
                        return work;
                    const workSubcategoryIds = [...new Set([...(work.work_subcategory_ids || []), addedPair.subcategoryId])];
                    const workTypeIds = [...new Set([...(work.work_type_ids || []), addedPair.workTypeId])];
                    return {
                        ...work,
                        work_subcategory_ids: workSubcategoryIds,
                        work_type_ids: workTypeIds,
                        title: workRequiredTitleFromSelection(db.master.workSubcategories, workSubcategoryIds, workTypeIds) || work.title,
                        updated_at: changedAt,
                    };
                })
                : db.workRequired;
            let nextCoverage = quotation.coverage;
            if (newItem.area_chips !== undefined) {
                const synced = syncQuotationLineScope({ ...db, workRequired: nextWorkRequired }, quotation, newItem, changedAt);
                nextWorkRequired = synced.workRequired;
                nextCoverage = synced.coverage;
            }
            const nextQuotation = {
                ...quotation,
                coverage: nextCoverage,
                scope_lines: scopeLines,
                items: scopeLines,
                ...totals,
                updated_at: changedAt,
            };
            const nextDb = {
                ...db,
                workRequired: nextWorkRequired,
                quotations: db.quotations.map((row: Quotation) => row.id === quotationId ? nextQuotation : row),
            };
            assertQuotationRelations(nextDb, nextQuotation, "Quotation");
            commitState({ db: nextDb });
        },
        updateQuotationItem: (quotationId, itemId, patch) => {
            const db = get().db;
            const quotation = db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "edit a quotation line");
            const existingItem = quotation.scope_lines.find((item: any) => item.id === itemId);
            const scopeLines = quotation.scope_lines.map((item: any) => {
                if (item.id !== itemId)
                    return item;
                const next = { ...item, ...patch };
                if (patch.area_chips !== undefined)
                    next.quantity = areaChipQuantity(next.area_chips);
                if (patch.quantity !== undefined || patch.area_chips !== undefined || patch.rate !== undefined || patch.extra_amounts !== undefined)
                    next.amount = quotationLineAmount(next);
                return next;
            });
            if (!scopeLines.some((item: any) => item.id === itemId))
                throw new Error("Quotation line not found.");
            const totals = quotationTotals(scopeLines);
            const changedAt = nowIso();
            const nextItem = scopeLines.find((item: any) => item.id === itemId)!;
            let nextWorkRequired = db.workRequired;
            let nextCoverage = quotation.coverage;

            if (nextItem.area_chips !== undefined && (
                patch.area_chips !== undefined
                || patch.rate !== undefined
                || patch.option_pairs !== undefined
            )) {
                const synced = syncQuotationLineScope(db, quotation, nextItem, changedAt);
                nextWorkRequired = synced.workRequired;
                nextCoverage = synced.coverage;
            }

            const nextQuotation = {
                ...quotation,
                coverage: nextCoverage,
                scope_lines: scopeLines,
                items: scopeLines,
                ...totals,
                updated_at: changedAt,
            };
            const nextDb = {
                ...db,
                workRequired: nextWorkRequired,
                quotations: db.quotations.map((row: any) => row.id === quotationId ? nextQuotation : row),
            };
            assertQuotationRelations(nextDb, nextQuotation, "Quotation");
            commitState({ db: nextDb });
            // Audit log for financial edits — records who changed what, when
            if (existingItem && (patch.quantity !== undefined || patch.rate !== undefined || patch.title !== undefined || patch.extra_amounts !== undefined)) {
                const actor = get().currentUser();
                const changes: any[] = [];
                if (patch.title !== undefined && patch.title !== existingItem.title)
                    changes.push({ id: `ch-${Date.now()}-t`, field: "title", before: existingItem.title, after: patch.title });
                if (patch.quantity !== undefined && patch.quantity !== existingItem.quantity)
                    changes.push({ id: `ch-${Date.now()}-q`, field: "quantity", before: existingItem.quantity, after: patch.quantity });
                if (patch.rate !== undefined && patch.rate !== existingItem.rate)
                    changes.push({ id: `ch-${Date.now()}-r`, field: "rate", before: existingItem.rate, after: patch.rate });
                if (patch.extra_amounts !== undefined)
                    changes.push({ id: `ch-${Date.now()}-x`, field: "additional work", before: existingItem.extra_amounts || {}, after: patch.extra_amounts });
                if (changes.length > 0) {
                    get().logAudit({
                        actor: actor.name,
                        actor_role: actor.role,
                        action: `Quotation line item edited: ${existingItem.title || "line item"}`,
                        entity_type: "quotation",
                        entity_id: quotationId,
                        entity_label: quotation.quotation_no,
                        kind: "update",
                        source_module: "quotationDesk",
                        reason: `Financial edit by ${actor.name} (${actor.role})`,
                        changes,
                    });
                }
            }
        },
        removeQuotationItem: (quotationId, itemId) => {
            const quotation = get().db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "remove a quotation line");
            const scopeLines = quotation.scope_lines.filter((item: any) => item.id !== itemId);
            if (scopeLines.length === quotation.scope_lines.length)
                throw new Error("Quotation line not found.");
            const totals = quotationTotals(scopeLines);
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: state.db.quotations.map((row: any) => row.id === quotationId
                        ? {
                            ...row,
                            scope_lines: scopeLines,
                            items: scopeLines,
                            ...totals,
                            updated_at: nowIso(),
                        }
                        : row),
                },
            }));
        },
        addQuotationMilestone: (quotationId, milestone) => {
            const quotation = get().db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "add a payment milestone");
            const newMilestone: import("../../types").PaymentTerm = {
                id: `pt-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                label: milestone.label || "New milestone",
                percentage: milestone.percentage ?? 0,
                due_event: milestone.due_event || "on_acceptance",
            };
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: state.db.quotations.map((row: any) => row.id === quotationId
                        ? {
                            ...row,
                            payment_terms: [...row.payment_terms, newMilestone],
                            updated_at: nowIso(),
                        }
                        : row),
                },
            }));
        },
        updateQuotationMilestone: (quotationId, milestoneId, patch) => {
            const quotation = get().db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "edit a payment milestone");
            const existingMilestone = quotation.payment_terms.find((term: any) => term.id === milestoneId);
            if (!existingMilestone)
                throw new Error("Payment milestone not found.");
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: state.db.quotations.map((row: any) => row.id === quotationId
                        ? {
                            ...row,
                            payment_terms: row.payment_terms.map((term: any) => term.id === milestoneId ? { ...term, ...patch } : term),
                            updated_at: nowIso(),
                        }
                        : row),
                },
            }));
            // Audit log for milestone percentage edits
            if (patch.percentage !== undefined && patch.percentage !== existingMilestone.percentage) {
                const actor = get().currentUser();
                get().logAudit({
                    actor: actor.name,
                    actor_role: actor.role,
                    action: `Payment milestone edited: ${existingMilestone.label || "milestone"}`,
                    entity_type: "quotation",
                    entity_id: quotationId,
                    entity_label: quotation.quotation_no,
                    kind: "update",
                    source_module: "quotationDesk",
                    reason: `Financial edit by ${actor.name} (${actor.role})`,
                    changes: [{ id: `ch-${Date.now()}-p`, field: "percentage", before: existingMilestone.percentage, after: patch.percentage }],
                });
            }
        },
        removeQuotationMilestone: (quotationId, milestoneId) => {
            const quotation = get().db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            assertQuotationEditable(quotation, "remove a payment milestone");
            if (!quotation.payment_terms.some((term: any) => term.id === milestoneId))
                throw new Error("Payment milestone not found.");
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: state.db.quotations.map((row: any) => row.id === quotationId
                        ? {
                            ...row,
                            payment_terms: row.payment_terms.filter((term: any) => term.id !== milestoneId),
                            updated_at: nowIso(),
                        }
                        : row),
                },
            }));
        },
        reviseQuotationWithHolds: (originalQuotationId, heldItemIds, holdReason) => {
            assertRole(get().currentUser().role, ["Owner", "Operations Manager"], "revise quotations");
            const state = get();
            const actor = state.currentUser();
            const original = state.db.quotations.find((quotation: any) => quotation.id === originalQuotationId);
            if (!original)
                throw new Error("Quotation not found.");
            if (original.status === "draft")
                throw new Error("Draft quotations are already editable; revise only after a commercial version is sent or accepted.");
            if (original.status === "cancelled")
                throw new Error("This quotation is already cancelled and retained only as history.");
            if (original.work_order_ids.length)
                throw new Error("A quotation linked to a Work Order cannot be cancelled. Create a controlled variation/change order instead.");
            const linkedScopes = state.db.acceptedScopes.filter((scope: any) => scope.quotation_id === original.id && scope.status !== "cancelled");
            if (linkedScopes.some((scope: any) => scope.work_order_id))
                throw new Error("A quotation scope already belongs to a Work Order. Create a controlled variation/change order instead.");
            const newId = genId("quote");
            const newNo = `${original.quotation_no}-R${original.revision_no + 1}`;
            const held = new Set(heldItemIds);
            const newItems: QuotationItem[] = original.scope_lines.map((item: any) => ({
                ...item,
                id: genId("qline"),
                source_item_id: item.id,
                held: held.has(item.id),
                hold_reason: held.has(item.id) ? holdReason : undefined,
            }));
            const activeItems = newItems.filter((item: any) => !item.held);
            const subtotal = activeItems.reduce((sum: any, item: any) => sum + item.amount, 0);
            const taxAmount = Math.round(activeItems.reduce((sum: any, item: any) => sum + (item.amount * (item.tax_rate || 0)) / 100, 0) * 100) / 100;
            const now = nowIso();
            const threadId = state.openThreadFor("quotation", newId, `Revision · ${newNo}`, [actor.name, original.customer_name || "Customer"]);
            const newQuote: Quotation = {
                ...original,
                id: newId,
                quotation_no: newNo,
                revision_no: original.revision_no + 1,
                parent_quotation_id: original.id,
                status: "draft",
                accepted_at: undefined,
                accepted_by: undefined,
                cancelled_at: undefined,
                cancelled_by: undefined,
                cancellation_reason: undefined,
                superseded_by_quotation_id: undefined,
                valid_until: addDays(today(), 14),
                coverage: original.coverage.map((coverage: any) => ({
                    ...coverage,
                    id: genId("coverage"),
                    status: "proposed" as const,
                })),
                scope_lines: newItems,
                items: newItems,
                subtotal,
                tax_amount: taxAmount,
                total_amount: subtotal + taxAmount,
                thread_id: threadId,
                work_order_ids: [],
                created_at: now,
                updated_at: now,
            };
            const priorScopeIds = new Set(linkedScopes.map((scope: any) => scope.id));
            const reason = holdReason?.trim() || `Superseded by editable revision ${newNo}.`;
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: [
                        newQuote,
                        ...state.db.quotations.map((quotation: any) => quotation.id === original.id
                            ? {
                                ...quotation,
                                status: "cancelled" as const,
                                cancelled_at: now,
                                cancelled_by: actor.name,
                                cancellation_reason: reason,
                                superseded_by_quotation_id: newId,
                                coverage: quotation.coverage.map((coverage: any) => ({
                                    ...coverage,
                                    status: "superseded" as const,
                                })),
                                updated_at: now,
                            }
                            : quotation),
                    ],
                    acceptedScopes: state.db.acceptedScopes.map((scope: any) => priorScopeIds.has(scope.id)
                        ? { ...scope, status: "cancelled" as const }
                        : scope),
                    contractorBids: state.db.contractorBids.map((bid: any) => priorScopeIds.has(bid.accepted_scope_id || "") &&
                        bid.status !== "selected"
                        ? { ...bid, status: "withdrawn" as const, updated_at: now }
                        : bid),
                    workRequired: state.db.workRequired.map((work: any) => original.coverage.some((coverage: any) => coverage.work_required_id === work.id)
                        ? {
                            ...work,
                            status: workRequiredStatusForQuotationRevision(state.db, work, original.id),
                            updated_at: now,
                        }
                        : work),
                },
            }));
            get().addThreadReply(threadId, {
                author: actor.name,
                role: actor.role,
                body: `${newNo} created as the editable successor to ${original.quotation_no}. The earlier commercial version is retained as Cancelled. ${held.size ? `${held.size} line(s) held.` : "No lines held; update the new draft as required."}`,
                kind: "decision",
            });
            get().logAudit({
                actor: actor.name,
                actor_role: actor.role,
                action: `Cancelled ${original.quotation_no} and created revision ${newNo}`,
                entity_type: "quotation",
                entity_id: newId,
                entity_label: newNo,
                kind: "decision",
            });
            return newId;
        },
        renegotiateQuotation: (originalQuotationId, reason, options) => {
            assertRole(get().currentUser().role, ["Owner", "Operations Manager"], "renegotiate quotations");
            const state = get();
            const actor = state.currentUser();
            const original = state.db.quotations.find((quotation: any) => quotation.id === originalQuotationId);
            if (!original)
                throw new Error("Quotation not found.");
            if (original.status === "draft")
                throw new Error("Draft quotations are already editable; use the draft itself instead of renegotiating.");
            if (original.status === "cancelled")
                throw new Error("This quotation is already cancelled and retained only as history.");
            const trimmedReason = (reason || "").trim();
            if (!trimmedReason)
                throw new Error("A renegotiation reason is required so the exception is auditable.");
            const hasWorkOrder = original.work_order_ids.length > 0;
            const linkedScopes = state.db.acceptedScopes.filter((scope: any) => scope.quotation_id === original.id && scope.status !== "cancelled");
            const scopeInWorkOrder = linkedScopes.some((scope: any) => scope.work_order_id);
            // The old hard block is gone: we now ALLOW renegotiation even when a
            // Work Order exists. The new revision is tagged as a "variation" in
            // that case, "renegotiation" otherwise. Both leave the original in
            // place as history (not cancelled) so the audit trail is complete.
            const revisionKind: Quotation["revision_kind"] = (hasWorkOrder || scopeInWorkOrder) ? "variation" : "renegotiation";
            const heldItemIds = options?.heldItemIds || [];
            const held = new Set(heldItemIds);
            const newId = genId("quote");
            const newNo = `${original.quotation_no}-R${original.revision_no + 1}`;
            const newItems: QuotationItem[] = original.scope_lines.map((item: any) => ({
                ...item,
                id: genId("qline"),
                source_item_id: item.id,
                held: held.has(item.id),
                hold_reason: held.has(item.id) ? trimmedReason : undefined,
            }));
            const activeItems = newItems.filter((item: any) => !item.held);
            const subtotal = activeItems.reduce((sum: any, item: any) => sum + item.amount, 0);
            const taxAmount = Math.round(activeItems.reduce((sum: any, item: any) => sum + (item.amount * (item.tax_rate || 0)) / 100, 0) * 100) / 100;
            const now = nowIso();
            const threadId = state.openThreadFor("quotation", newId, `${revisionKind === "variation" ? "Variation" : "Renegotiation"} · ${newNo}`, [actor.name, original.customer_name || "Customer"]);
            const newQuote: Quotation = {
                ...original,
                id: newId,
                quotation_no: newNo,
                revision_no: original.revision_no + 1,
                parent_quotation_id: original.id,
                status: "draft",
                accepted_at: undefined,
                accepted_by: undefined,
                cancelled_at: undefined,
                cancelled_by: undefined,
                cancellation_reason: undefined,
                superseded_by_quotation_id: undefined,
                valid_until: addDays(today(), 14),
                coverage: original.coverage.map((coverage: any) => ({
                    ...coverage,
                    id: genId("coverage"),
                    status: "proposed" as const,
                })),
                scope_lines: newItems,
                items: newItems,
                subtotal,
                tax_amount: taxAmount,
                total_amount: subtotal + taxAmount,
                thread_id: threadId,
                work_order_ids: [],
                revision_kind: revisionKind,
                revision_reason: trimmedReason,
                revision_approved_by: actor.name,
                created_at: now,
                updated_at: now,
            };
            // NOTE: the original quotation is NOT cancelled — it stays as history.
            // Only its `superseded_by_quotation_id` is set so the chain is traceable.
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: [
                        newQuote,
                        ...state.db.quotations.map((quotation: any) => quotation.id === original.id
                            ? {
                                ...quotation,
                                superseded_by_quotation_id: newId,
                                updated_at: now,
                            }
                            : quotation),
                    ],
                },
            }));
            const auditAction = revisionKind === "variation"
                ? `Variation ${newNo} created from ${original.quotation_no} (Work Order already active) — reason: "${trimmedReason}"`
                : `Renegotiation ${newNo} created from ${original.quotation_no} — reason: "${trimmedReason}"`;
            get().logAudit({
                actor: actor.name,
                actor_role: actor.role,
                action: auditAction,
                entity_type: "quotation",
                entity_id: newId,
                entity_label: newNo,
                kind: "decision",
            });
            get().addThreadReply(threadId, {
                author: actor.name,
                role: actor.role,
                body: `${newNo} created as a ${revisionKind} of ${original.quotation_no}. Reason: "${trimmedReason}". ${options?.note ? options.note + " " : ""}The original is retained as history.${held.size ? ` ${held.size} line(s) held.` : ""}`,
                kind: "decision",
            });
            return newId;
        },
        reopenJobForBidding: (workOrderId) => {
            const before = get().db.workOrders.find((workOrder: any) => workOrder.id === workOrderId);
            if (!before)
                throw new Error("Work Order not found.");
            if (before.status !== "scheduled" && before.status !== "on_hold") {
                throw new Error("Bidding can only be re-opened before execution starts. Use contractor abandonment for active work.");
            }
            assertWorkOrderStatusTransition(before.status, "scheduled");
            const now = nowIso();
            commitState((s: any) => ({
                db: {
                    ...s.db,
                    workOrders: s.db.workOrders.map((j: any) => j.id === workOrderId
                        ? {
                            ...j,
                            contractor_id: undefined,
                            contractor_name: undefined,
                            status: "scheduled",
                            updated_at: now,
                        }
                        : j),
                    contractorBids: s.db.contractorBids.map((b: any) => b.work_order_id === workOrderId &&
                        (b.status === "selected" || b.status === "submitted")
                        ? { ...b, status: "withdrawn", updated_at: now }
                        : b),
                    workRequired: s.db.workRequired.map((work: any) => before.work_required_ids.includes(work.id)
                        ? {
                            ...work,
                            status: workRequiredStatusAfterWorkOrderChange(s.db, work, workOrderId, "scheduled"),
                            updated_at: now,
                        }
                        : work),
                },
            }));
            const workOrder = get().db.workOrders.find((j: any) => j.id === workOrderId);
            get().logAudit({
                actor: get().currentUser().name,
                actor_role: get().currentUser().role,
                action: `Reopened bidding for ${workOrder?.work_order_no || workOrderId}`,
                entity_type: "workOrder",
                entity_id: workOrderId,
                entity_label: workOrder?.work_order_no,
                kind: "decision",
            });
        },
        acceptQuotationForBidding: (quotationId, options = {}) => {
            assertRole(get().currentUser().role, ["Owner", "Operations Manager"], "accept quotations");
            const state = get();
            const actor = state.currentUser();
            const quotation = state.db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            if (quotation.status === "cancelled")
                throw new Error("Cancelled quotation versions are historical and cannot be accepted. Open the current revision instead.");
            if (quotation.work_order_ids.length)
                throw new Error("Quotation is already linked to a Work Order and cannot be accepted again.");
            const unallocated = unallocatedQuotationLines(quotation);
            if (unallocated.length)
                throw new Error(`Link every priced item to Work Required before accepting: ${unallocated.map((line) => line.title).join(", ")}. No amount has been accepted.`);
            const requestedIds = options.coverageIds?.length
                ? Array.from(new Set(options.coverageIds))
                : quotation.coverage
                    .filter((coverage: any) => coverage.status !== "accepted")
                    .map((coverage: any) => coverage.id);
            if (!requestedIds.length)
                throw new Error("Choose at least one quotation scope to accept.");
            const selectedCoverage = quotation.coverage.filter((coverage: any) => requestedIds.includes(coverage.id));
            if (selectedCoverage.length !== requestedIds.length)
                throw new Error("One or more selected quotation scopes no longer exist.");
            const overlappingScope = state.db.acceptedScopes.find((scope: any) =>
                scope.quotation_id !== quotation.id &&
                scope.customer_id === quotation.customer_id &&
                scope.site_id === quotation.site_id &&
                selectedCoverage.some((coverage: any) => acceptedScopeOverlapsCoverage(scope, coverage)));
            if (overlappingScope) {
                const earlierQuotation = state.db.quotations.find((row: any) => row.id === overlappingScope.quotation_id);
                throw new Error(`This work is already active under ${earlierQuotation?.quotation_no || "another quotation"}. Cancel or supersede that accepted scope before accepting a replacement.`);
            }
            const existingScopeWorkIds = new Set(state.db.acceptedScopes
                .filter((scope: any) => scope.quotation_id === quotation.id &&
                scope.status !== "cancelled")
                .map((scope: any) => scope.work_required_id));
            const coverageToAccept = selectedCoverage.filter((coverage: any) => !existingScopeWorkIds.has(coverage.work_required_id));
            if (!coverageToAccept.length)
                throw new Error("The selected quotation scope is already accepted.");
            const warnings = quotationAcceptanceWarnings(state.db, quotation, requestedIds);
            if (warnings.length && !options.acceptWithWarnings)
                throw new Error(`Acceptance warning: ${warnings.join(" ")}`);
            assertQuotationRelations(state.db, quotation, "Quotation acceptance");
            const acceptedAt = nowIso();
            const acceptedScopes = coverageToAccept.map((coverage: any) => ({
                id: genId("acceptedScope"),
                quotation_id: quotation.id,
                customer_id: quotation.customer_id,
                site_id: quotation.site_id,
                work_required_id: coverage.work_required_id,
                area_ids: coverage.area_ids,
                measurement_revision_ids: coverage.measurement_revision_ids,
                label: coverage.coverage_label,
                accepted_value: coverageAcceptedValue(quotation, coverage),
                status: "contractor_bidding" as const,
                accepted_at: acceptedAt,
            }));
            commitState((state: any) => ({
                db: {
                    ...state.db,
                    quotations: state.db.quotations.map((row: any) => row.id === quotation.id
                        ? {
                            ...row,
                            status: "accepted" as const,
                            accepted_at: row.accepted_at || acceptedAt,
                            accepted_by: row.accepted_by || actor.name,
                            coverage: row.coverage.map((coverage: any) => requestedIds.includes(coverage.id)
                                ? { ...coverage, status: "accepted" as const }
                                : coverage),
                            updated_at: acceptedAt,
                        }
                        : row),
                    acceptedScopes: [...acceptedScopes, ...state.db.acceptedScopes],
                    workRequired: state.db.workRequired.map((work: any) => coverageToAccept.some((coverage: any) => coverage.work_required_id === work.id)
                        ? {
                            ...work,
                            status: workRequiredStatusAfterQuotationAcceptance(work.status),
                            updated_at: acceptedAt,
                        }
                        : work),
                    // Site stage: acceptance awards the Site.
                    sites: advanceSitesStage(state.db.sites, quotation.site_id, "awarded", acceptedAt),
                },
            }));
            const warningText = warnings.length
                ? ` Warning override recorded: ${warnings.join(" ")}`
                : "";
            const note = options.note?.trim() ? ` Note: ${options.note.trim()}` : "";
            const threadId = quotation.thread_id ||
                get().openThreadFor("quotation", quotation.id, `${quotation.quotation_no} · ${quotation.title}`, [actor.name, quotation.customer_name || "Customer"]);
            get().addThreadReply(threadId, {
                author: actor.name,
                role: actor.role,
                body: `Accepted ${coverageToAccept.length} scope(s) for contractor bidding. No acceptance proof was required.${warningText}${note}`,
                kind: "decision",
            });
            get().logAudit({
                actor: actor.name,
                actor_role: actor.role,
                action: `Accepted ${coverageToAccept.length} scope(s) from ${quotation.quotation_no} for contractor bidding${warnings.length ? " with warning override" : ""}`,
                entity_type: "quotation",
                entity_id: quotation.id,
                entity_label: quotation.quotation_no,
                kind: "decision",
                source_module: "quotations",
                // Cross-post: quotation acceptance is relevant to the Customer and Site threads.
                cross_post: [
                    { entity_type: "customer", entity_id: quotation.customer_id },
                    ...(quotation.site_id ? [{ entity_type: "site", entity_id: quotation.site_id }] : []),
                ],
            });
            // E: fire automation for quotation_accepted.
            get().fireAutomation("quotation_accepted", {
                quotationId: quotation.id,
                quotationNo: quotation.quotation_no,
                customerId: quotation.customer_id,
                siteId: quotation.site_id,
                amount: quotation.total_amount,
                coverageIds: requestedIds,
            });
            return acceptedScopes[0]?.id || "";
        },
        approveQuotationDiscount: (quotationId) => {
            assertRole(get().currentUser().role, ["Owner"], "approve quotation discounts");
            const actor = get().currentUser();
            const quotation = get().db.quotations.find((row: any) => row.id === quotationId);
            if (!quotation)
                throw new Error("Quotation not found.");
            if (!quotation.pending_approval)
                throw new Error("This quotation is not held for discount approval.");
            const now = nowIso();
            commitState((s: any) => ({
                db: {
                    ...s.db,
                    quotations: s.db.quotations.map((row: any) => row.id === quotationId
                        ? {
                            ...row,
                            pending_approval: false,
                            approval_reason: undefined,
                            updated_at: now,
                        }
                        : row),
                },
            }));
            const threadId = quotation.thread_id ||
                get().openThreadFor("quotation", quotation.id, `${quotation.quotation_no} · ${quotation.title}`, [actor.name, quotation.customer_name || "Customer"]);
            get().addThreadReply(threadId, {
                author: actor.name,
                role: actor.role,
                body: `Discount of ${quotation.discount_pct ?? 0}% approved by owner. Quotation is no longer held.`,
                kind: "decision",
            });
            get().logAudit({
                actor: actor.name,
                actor_role: actor.role,
                action: `Approved ${quotation.discount_pct ?? 0}% discount on ${quotation.quotation_no}`,
                entity_type: "quotation",
                entity_id: quotation.id,
                entity_label: quotation.quotation_no,
                kind: "approve",
                source_module: "quotations",
                reason: `Owner approved the discount hold: ${quotation.approval_reason || "policy threshold exceeded"}`,
                cross_post: [
                    { entity_type: "customer", entity_id: quotation.customer_id },
                ],
            });
            // E: fire automation for approval_decided.
            get().fireAutomation("approval_decided", {
                kind: "quotation_discount",
                entityId: quotation.id,
                entityLabel: quotation.quotation_no,
                decision: "approved",
                actor: actor.name,
            });
        },
        updateJob: (id, patch) => {
            const now = nowIso();
            const before = get().db.workOrders.find((workOrder: any) => workOrder.id === id);
            if (!before)
                throw new Error("Work Order not found.");
            if (patch.progress !== undefined && patch.progress !== before.progress) {
                throw new Error("Work Order progress can only be changed by verifying a daily execution log.");
            }
            if (patch.status) {
                assertWorkOrderStatusTransition(before.status, patch.status);
            }
            if (patch.status === "completed" && before.progress < 100) {
                throw new Error(`Work Order ${before.work_order_no} cannot be completed until verified progress reaches 100%.`);
            }
            assertWorkOrderRelations(get().db, { ...before, ...patch }, "Work Order");
            const nextWorkOrderStatus = patch.status;
            commitState((s: any) => ({
                db: {
                    ...s.db,
                    workOrders: s.db.workOrders.map((workOrder: any) => workOrder.id === id
                        ? { ...workOrder, ...patch, updated_at: now }
                        : workOrder),
                    workRequired: nextWorkOrderStatus && before
                        ? s.db.workRequired.map((work: any) => ({ ...before, ...patch }).work_required_ids.includes(work.id)  // STAGE-5-FIX (5.12): use patched ids
                            ? {
                                ...work,
                                status: workRequiredStatusAfterWorkOrderChange(s.db, work, id, nextWorkOrderStatus),
                                updated_at: now,
                            }
                            : work)
                        : s.db.workRequired,
                    // Site stage: a completed Work Order completes the Site.
                    sites: advanceSitesStage(s.db.sites, before.site_id, nextWorkOrderStatus === "completed" ? "completed" : undefined, now),
                },
            }));
            const workOrder = get().db.workOrders.find((row: any) => row.id === id);
            const actor = get().currentUser();
            if (workOrder &&
                (patch.status ||
                    patch.contractor_id ||
                    patch.with_material !== undefined ||
                    patch.progress !== undefined ||
                    patch.title !== undefined ||
                    patch.start_date !== undefined ||
                    patch.expected_end !== undefined)) {
                const bits: string[] = [];
                const changes: any[] = [];
                if (patch.title !== undefined && patch.title !== before.title) {
                    bits.push(`title → ${patch.title}`);
                    changes.push({ id: `ch-${Date.now()}-t`, field: "title", before: before.title, after: patch.title });
                }
                if (patch.status)
                    bits.push(`status → ${patch.status}`);
                if (patch.contractor_id) {
                    bits.push(`contractor → ${patch.contractor_name || patch.contractor_id}`);
                    changes.push({ id: `ch-${Date.now()}-c`, field: "contractor", before: before.contractor_name, after: patch.contractor_name });
                }
                if (patch.with_material !== undefined)
                    bits.push(`mode → ${patch.with_material ? "with-material" : "labour-only"}`);
                if (patch.progress !== undefined)
                    bits.push(`progress → ${patch.progress}%`);
                if (patch.start_date !== undefined && patch.start_date !== before.start_date) {
                    bits.push(`start → ${patch.start_date}`);
                    changes.push({ id: `ch-${Date.now()}-s`, field: "start_date", before: before.start_date, after: patch.start_date });
                }
                if (patch.expected_end !== undefined && patch.expected_end !== before.expected_end) {
                    bits.push(`end → ${patch.expected_end}`);
                    changes.push({ id: `ch-${Date.now()}-e`, field: "expected_end", before: before.expected_end, after: patch.expected_end });
                }
                get().logAudit({
                    actor: actor.name,
                    actor_role: actor.role,
                    action: `Updated work order ${workOrder.work_order_no}: ${bits.join(", ")}`,
                    entity_type: "workOrder",
                    entity_id: id,
                    entity_label: workOrder.work_order_no,
                    kind: "update",
                    reason: `Edited by ${actor.name} (${actor.role})`,
                    changes: changes.length > 0 ? changes : undefined,
                });
            }
        },
    };
}

