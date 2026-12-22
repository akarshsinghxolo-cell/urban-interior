import type { Customer } from "./types";
import { normalizeCustomerRow } from "./customer-record";
import { normalizeContractorIdentity } from "./contractor-profile";
import sourceCategories from "@/data/work-category-master.json";
import { normalizeStorageMaster } from "./storage";
import type { Article, ArticleVariant, LineItem, Master, MasterUnit, RDashDatabase, VendorRate, WorkCategory, WorkRequiredArticle, WorkSubcategory, } from "./types";
import { defaultWorkTypeId, normalizeWorkSubcategoryWorkTypes, workRequiredTitleFromSelection, workTypesForSubcategory, workSubcategoryCategoryIds } from "./work-types";
export const WORK_CATALOG_VERSION = "1.0.0";
type CatalogMaterial = {
    n: string;
    u?: string;
    r?: number;
    v?: string;
    p?: string;
};
type CatalogItem = {
    id: string;
    name: string;
    unit: string;
    matRate?: number;
    labRate?: number;
    notes?: string;
    mats?: CatalogMaterial[];
};
type CatalogCategory = {
    id: string;
    name: string;
    items: CatalogItem[];
};
const raw = sourceCategories as CatalogCategory[];
const timestamp = "2026-06-27T00:00:00.000Z";
const unitDefinitions: Array<[
    string,
    string,
    NonNullable<MasterUnit["family"]>
]> = [
    ["sqft", "Square feet", "area"],
    ["rft", "Running feet", "length"],
    ["pcs", "Pieces", "count"],
    ["kg", "Kilograms", "weight"],
    ["ltr", "Litres", "volume"],
    ["box", "Box", "package"],
    ["roll", "Roll", "package"],
    ["bag", "Bag", "package"],
    ["set", "Set", "count"],
    ["sheet", "Sheet", "count"],
    ["nos", "Numbers", "count"],
    ["mtr", "Metres", "length"],
    ["cft", "Cubic feet", "volume"],
    ["pair", "Pair", "count"],
    ["tube", "Tube", "package"],
    ["unit", "Unit", "count"],
    ["workOrder", "WorkOrder", "other"],
];
export function normalizeCatalogName(value: string | undefined) {
    return (value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export type WorkTaxonomyKind = "category" | "subcategory" | "workType";
export type WorkTaxonomyReference = { collection: string; count: number };

function containsExactId(value: unknown, targetId: string): boolean {
    if (value === targetId)
        return true;
    if (Array.isArray(value))
        return value.some((entry) => containsExactId(entry, targetId));
    if (!value || typeof value !== "object")
        return false;
    return Object.values(value).some((entry) => containsExactId(entry, targetId));
}

function collectionLabel(collection: string) {
    const name = collection.replace(/^master\./, "").replace(/([a-z])([A-Z])/g, "$1 $2");
    return name.replace(/^./, (letter) => letter.toUpperCase());
}

/** Exact-ID reverse references used by Master Setup before permanent deletion. */
export function workTaxonomyReferences(db: RDashDatabase, kind: WorkTaxonomyKind, targetId: string): WorkTaxonomyReference[] {
    const collections: Array<[string, unknown[]]> = [];
    for (const [key, value] of Object.entries(db)) {
        if (key === "master" || !Array.isArray(value)) continue;
        collections.push([key, value]);
    }
    for (const [key, value] of Object.entries(db.master)) {
        if (Array.isArray(value)) collections.push([`master.${key}`, value]);
    }

    return collections.flatMap(([collection, rows]) => {
        if (kind !== "category" && collection === "auditLog") return [];
        const count = rows.filter((row) => {
            if (!row || typeof row !== "object") return false;
            const record = row as Record<string, unknown>;
            if (kind === "category" && collection === "master.workCategories" && record.id === targetId) return false;
            if (kind === "subcategory" && collection === "master.workSubcategories" && record.id === targetId) return false;
            if (kind === "workType" && collection === "master.workSubcategories"
                && Array.isArray(record.work_types)
                && record.work_types.some((entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).id === targetId)) return false;
            return containsExactId(row, targetId);
        }).length;
        return count ? [{ collection: collectionLabel(collection), count }] : [];
    });
}

export function workTaxonomyReferenceSummary(references: WorkTaxonomyReference[]): string {
    const shown = references.slice(0, 4).map((reference) => `${reference.collection} (${reference.count})`);
    const hidden = references.length - shown.length;
    return `${shown.join(", ")}${hidden > 0 ? ` and ${hidden} more` : ""}`;
}

function replaceWorkTypeReference(value: unknown, sourceId: string, replacementId: string, sourceName: string, replacementName: string, key?: string): unknown {
    if (value === sourceId) return replacementId;
    if (Array.isArray(value)) {
        const replaced = value.map((entry) => replaceWorkTypeReference(entry, sourceId, replacementId, sourceName, replacementName));
        if (key === "work_type_ids") return [...new Set(replaced)];
        if (key === "option_pairs") {
            const seen = new Set<string>();
            return replaced.filter((entry) => {
                if (!entry || typeof entry !== "object") return true;
                const pair = entry as Record<string, unknown>;
                const pairKey = `${String(pair.subcategory_id || "")}::${String(pair.work_type_id || "")}`;
                if (seen.has(pairKey)) return false;
                seen.add(pairKey);
                return true;
            });
        }
        return replaced;
    }
    if (!value || typeof value !== "object") return value;
    const source = value as Record<string, unknown>;
    const replaced = Object.fromEntries(Object.entries(source).map(([entryKey, entryValue]) => [
        entryKey,
        replaceWorkTypeReference(entryValue, sourceId, replacementId, sourceName, replacementName, entryKey),
    ]));
    if (source.work_type_id === sourceId) {
        if (typeof source.work_type_name === "string") replaced.work_type_name = replacementName;
        if (typeof source.title === "string") replaced.title = source.title.replaceAll(sourceName, replacementName);
        if (typeof source.trade === "string") replaced.trade = source.trade.replaceAll(sourceName, replacementName);
    }
    return replaced;
}

/** Reassign every exact work-type reference before permanently removing its catalogue definition. */
export function forceDeleteWorkType(db: RDashDatabase, workId: string, sourceId: string, replacementId: string): { db: RDashDatabase; movedReferences: number } {
    const work = db.master.workSubcategories.find((row) => row.id === workId);
    const source = work && workTypesForSubcategory(work).find((row) => row.id === sourceId);
    const replacement = work && workTypesForSubcategory(work).find((row) => row.id === replacementId);
    if (!work || !source || !replacement || replacement.status === "archived" || sourceId === replacementId) throw new Error("An active replacement work type from the same subcategory is required.");

    const now = new Date().toISOString();
    const movedReferences = workTaxonomyReferences(db, "workType", sourceId).reduce((sum, row) => sum + row.count, 0);
    const next = replaceWorkTypeReference(db, sourceId, replacementId, source.name, replacement.name) as RDashDatabase;
    next.auditLog = db.auditLog;
    next.master.workSubcategories = db.master.workSubcategories.map((row) => row.id === workId ? {
        ...(replaceWorkTypeReference(row, sourceId, replacementId, source.name, replacement.name) as WorkSubcategory),
        work_types: workTypesForSubcategory(row).filter((entry) => entry.id !== sourceId),
        work_type_replacements: { ...row.work_type_replacements, [sourceId]: replacementId },
        updated_at: now,
    } : replaceWorkTypeReference(row, sourceId, replacementId, source.name, replacement.name) as WorkSubcategory);
    next.workRequired = next.workRequired.map((row, index) => {
        if (!(db.workRequired[index]?.work_type_ids || []).includes(sourceId)) return row;
        return {
            ...row,
            work_type_ids: [...new Set(row.work_type_ids || [])],
            title: workRequiredTitleFromSelection(next.master.workSubcategories, row.work_subcategory_ids || [], row.work_type_ids) || row.title,
            updated_at: now,
        };
    });
    const existingContractorRateKeys = new Set(db.master.contractorRates
        .filter((rate) => rate.work_type_id === replacementId)
        .map((rate) => `${rate.contractor_id}::${rate.work_subcategory_id || ""}`));
    next.master.contractorRates = next.master.contractorRates
        .filter((rate, index) => db.master.contractorRates[index]?.work_type_id !== sourceId
            || !existingContractorRateKeys.has(`${rate.contractor_id}::${rate.work_subcategory_id || ""}`))
        .filter((rate, index, rows) => index === rows.findIndex((candidate) =>
            candidate.contractor_id === rate.contractor_id
            && candidate.work_subcategory_id === rate.work_subcategory_id
            && candidate.work_type_id === rate.work_type_id));
    next.master.contractors = next.master.contractors.map((contractor) => {
        const original = db.master.contractors.find((row) => row.id === contractor.id);
        return {
            ...contractor,
            work_capabilities: contractor.work_capabilities?.map((capability) => {
                const originalRates = original?.work_capabilities?.find((row) => row.subcategory_id === capability.subcategory_id)?.work_type_rates || [];
                const replacementExists = originalRates.some((row) => row.work_type_id === replacementId);
                return {
                    ...capability,
                    work_type_rates: capability.work_type_rates
                        ?.filter((_rate, index) => originalRates[index]?.work_type_id !== sourceId || !replacementExists)
                        .filter((rate, index, rows) => index === rows.findIndex((candidate) => candidate.work_type_id === rate.work_type_id)),
                };
            }),
        };
    });
    return { db: next, movedReferences };
}

/** Remove the offered service; keep a non-selectable identity only for historical records. */
export function deleteWorkSubcategory(db: RDashDatabase, workId: string): RDashDatabase {
    const work = db.master.workSubcategories.find((row) => row.id === workId);
    if (!work || work.id.startsWith("deleted-subcategory:")) throw new Error("Subcategory is unavailable.");
    const placeholderId = `deleted-subcategory:${work.id}`;
    const sourceName = work.name;
    const mapIds = new Set(db.master.subcategoryArticleMap.filter((row) => row.work_required_id === workId).map((row) => row.id));
    const next = structuredClone(db);
    next.master.workSubcategories = next.master.workSubcategories.filter((row) => row.id !== workId && row.id !== placeholderId);
    next.master.subcategoryArticleMap = next.master.subcategoryArticleMap.filter((row) => !mapIds.has(row.id));
    next.master.contractorRates = next.master.contractorRates.filter((row) => row.work_subcategory_id !== workId);
    next.master.contractors = next.master.contractors.map((row) => ({
        ...row,
        work_capabilities: row.work_capabilities?.filter((entry) => entry.subcategory_id !== workId),
        specializations: row.specializations?.filter((name) => name !== work.name && !name.startsWith(`${work.name} · `)),
        trade: row.trade === work.name || row.trade?.startsWith(`${work.name} · `) ? undefined : row.trade,
    }));
    const hasHistory = workTaxonomyReferences(next, "subcategory", workId).length > 0
        || workTaxonomyReferences(next, "subcategory", placeholderId).length > 0;
    function replace(value: unknown): unknown {
        if (value === workId) return placeholderId;
        if (typeof value === "string" && mapIds.has(value)) return undefined;
        if (Array.isArray(value)) return value.map(replace).filter((entry) => entry !== undefined);
        if (!value || typeof value !== "object") return value;
        const row = value as Record<string, unknown>;
        const result = Object.fromEntries(Object.entries(row).map(([key, entry]) => [key, replace(entry)]));
        if (containsExactId(row, workId)) {
            for (const key of ["title", "subcategory_name", "work_subcategory_name"]) {
                if (typeof row[key] === "string") result[key] = row[key].replaceAll(sourceName, "Deleted subcategory");
            }
        }
        return result;
    }
    const result = replace(next) as RDashDatabase;
    result.auditLog = db.auditLog;
    if (hasHistory) result.master.workSubcategories.push({
        id: placeholderId, name: "Deleted subcategory", category_id: work.category_id,
        category_ids: work.category_ids, unit_id: work.unit_id, work_types: workTypesForSubcategory(work),
        status: "archived", archive_reason: "Historical reference only; service deleted", updated_at: new Date().toISOString(),
    });
    return result;
}
export function resolveUnitId(value: string | undefined) {
    const normalized = normalizeCatalogName(value).replace(/\./g, "");
    const aliases: Record<string, string> = {
        piece: "pcs", pieces: "pcs", pc: "pcs", pcs: "pcs",
        number: "nos", numbers: "nos", nos: "nos",
        litre: "ltr", litres: "ltr", liter: "ltr", liters: "ltr",
        meter: "mtr", meters: "mtr", metre: "mtr", metres: "mtr",
        "sq ft": "sqft", "square foot": "sqft", "square feet": "sqft", sft: "sqft",
        "cu ft": "cft", "cubic foot": "cft", "cubic feet": "cft",
        "running foot": "rft", "running feet": "rft", feet: "rft", foot: "rft", ft: "rft",
        pairs: "pair", tubes: "tube", units: "unit",
    };
    return aliases[normalized] || normalized || "pcs";
}
type CatalogCore = Pick<Master, "catalog_version" | "units" | "workCategories" | "workSubcategories" | "articles" | "articleVariants" | "subcategoryArticleMap" | "workOptionGroups" | "workOptionValues">;
export function buildWorkCategoryCatalog(): CatalogCore {
    const units: MasterUnit[] = unitDefinitions.map(([id, name, family]) => ({ id, symbol: id, name, family }));
    const unitIds = new Set(units.map((unit) => unit.id));
    const ensureUnit = (symbol: string | undefined) => {
        const id = resolveUnitId(symbol);
        if (!unitIds.has(id)) {
            units.push({ id, symbol: id, name: id.toUpperCase(), family: "other" });
            unitIds.add(id);
        }
        return id;
    };
    const workCategories: WorkCategory[] = raw.map((category, index) => ({
        id: category.id,
        name: category.name,
        sort_order: index,
        created_at: timestamp,
        updated_at: timestamp,
    }));
    const workSubcategories: WorkSubcategory[] = [];
    const articles: Article[] = [];
    const subcategoryArticleMap: WorkRequiredArticle[] = [];
    const articleByName = new Map<string, Article>();
    raw.forEach((category) => {
        category.items.forEach((item) => {
            // These two catalogue identities were explicitly confirmed as shared services.
            const sharedCategoryNames = item.name === "Texture Paint (Exterior)"
                ? ["Paint Work", "Facade & Exterior Cladding"]
                : item.name === "Glazing Work" ? ["Facade & Exterior Cladding", "Glass Work"] : [];
            if (sharedCategoryNames.length && workSubcategories.some((row) => row.name === item.name)) return;
            const subcategory: WorkSubcategory = {
                id: item.id,
                category_id: category.id,
                ...(sharedCategoryNames.length ? { category_ids: workCategories.filter((row) => sharedCategoryNames.includes(row.name)).map((row) => row.id) } : {}),
                name: item.name,
                unit_id: ensureUnit(item.unit),
                work_types: [{
                    id: defaultWorkTypeId(item.id),
                    name: "Standard",
                    unit_id: ensureUnit(item.unit),
                    notes: item.notes || "",
                    created_at: timestamp,
                    updated_at: timestamp,
                }],
                notes: item.notes || "",
                work_required_article_ids: [],
                created_at: timestamp,
                updated_at: timestamp,
            };
            (item.mats || []).forEach((material, materialIndex) => {
                const normalized = normalizeCatalogName(material.n);
                let article = articleByName.get(normalized);
                const unitId = ensureUnit(material.u || item.unit);
                if (!article) {
                    article = {
                        id: `article_${articles.length + 1}`,
                        name: material.n,
                        normalized_name: normalized,
                        category_id: category.id,
                        unit_id: unitId,
                        default_unit_id: unitId,
                        base_rate: Number(material.r || 0),
                        variant_ids: [],
                        created_at: timestamp,
                        updated_at: timestamp,
                    };
                    articleByName.set(normalized, article);
                    articles.push(article);
                }
                const row: WorkRequiredArticle = {
                    id: `wia_${item.id}_${materialIndex + 1}`,
                    work_required_id: item.id,
                    article_id: article.id,
                    unit_id: unitId,
                    reference_rate: Number(material.r || 0),
                    variation_note: material.v || "",
                    product_note: material.p || "",
                    created_at: timestamp,
                    updated_at: timestamp,
                };
                subcategory.work_required_article_ids!.push(row.id);
                subcategoryArticleMap.push(row);
            });
            workSubcategories.push(subcategory);
        });
    });
    return {
        catalog_version: WORK_CATALOG_VERSION,
        units,
        workCategories,
        workSubcategories,
        articles,
        articleVariants: [],
        subcategoryArticleMap,
        workOptionGroups: [],
        workOptionValues: [],
    };
}
function ensureMediaCollections(input: Master): Master {
    return {
        ...input,
        storageAccounts: input.storageAccounts || [],
        storageFolderTemplates: input.storageFolderTemplates || [],
        storageFolderInstances: input.storageFolderInstances || [],
        fileAssets: input.fileAssets || [],
        catalogues: input.catalogues || [],
        catalogueArticleVendorLinks: input.catalogueArticleVendorLinks || [],
        pinterestBoards: input.pinterestBoards || [],
        referenceMedia: input.referenceMedia || [],
    };
}
function normalizeCatalogMaster(input: Master): Master {
    const storageNormalized = normalizeStorageMaster(ensureMediaCollections(input));
    const normalizedInput: Master = {
        ...storageNormalized,
        workSubcategories: Array.isArray(storageNormalized.workSubcategories)
            ? storageNormalized.workSubcategories.map(normalizeWorkSubcategoryWorkTypes)
            : [],
    };
    if (normalizedInput.catalog_version === WORK_CATALOG_VERSION &&
        Array.isArray(normalizedInput.units) &&
        Array.isArray(normalizedInput.workCategories) &&
        Array.isArray(normalizedInput.workSubcategories) &&
        Array.isArray(normalizedInput.articles) &&
        Array.isArray(normalizedInput.articleVariants) &&
        Array.isArray(normalizedInput.subcategoryArticleMap)) {
        return normalizedInput;
    }
    const catalog = buildWorkCategoryCatalog();
    const fresh: Master = {
        ...normalizedInput,
        ...catalog,
        vendors: normalizedInput.vendors || [],
        contractors: normalizedInput.contractors || [],
        staff: normalizedInput.staff || [],
        sourcePartners: normalizedInput.sourcePartners || [],
        commissionRules: normalizedInput.commissionRules || [],
        contractorRates: normalizedInput.contractorRates || [],
        customerRateSuggestions: normalizedInput.customerRateSuggestions || [],
        vendorRates: [],
        vendorRateHistories: normalizedInput.vendorRateHistories || [],
    };
    const validArticleIds = new Set(fresh.articles.map((article) => article.id));
    const validVariantIds = new Set(fresh.articleVariants.map((variant) => variant.id));
    const reconciled = (normalizedInput.vendorRates || []).filter((rate) =>
        validArticleIds.has(rate.article_id)
        && (!rate.variant_id || validVariantIds.has(rate.variant_id))
        && (!rate.variant_id || fresh.articleVariants.some((variant) => variant.id === rate.variant_id && variant.article_id === rate.article_id))
    ).map((rate) => ({
        ...rate,
        status: rate.status === "inactive" ? "inactive" as const : "active" as const,
        created_at: rate.created_at || rate.updated_at || timestamp,
        updated_at: rate.updated_at || timestamp,
    }));
    fresh.vendorRates = reconciled;
    return fresh;
}
function repairLineItem(item: LineItem, master: Master): LineItem {
    const validArticleIds = new Set(master.articles.map((article) => article.id));
    const validMapIds = new Set(master.subcategoryArticleMap.map((row) => row.id));
    const validVariantIds = new Set(master.articleVariants.map((variant) => variant.id));
    const validUnits = new Set(master.units.map((unit) => unit.id));
    const next = { ...item };
    if (next.article_id && !validArticleIds.has(next.article_id))
        next.article_id = undefined;
    if (next.work_required_article_id && !validMapIds.has(next.work_required_article_id))
        next.work_required_article_id = undefined;
    if (next.variant_id && !validVariantIds.has(next.variant_id))
        next.variant_id = undefined;
    if (next.unit_id && !validUnits.has(next.unit_id))
        next.unit_id = undefined;
    if (next.work_required_article_id) {
        const row = master.subcategoryArticleMap.find((entry) => entry.id === next.work_required_article_id);
        if (row) {
            next.article_id = row.article_id;
            const work = master.workSubcategories.find((entry) => entry.id === row.work_required_id);
            if (work && !next.category_id)
                next.category_id = work.category_id;
            const variant = next.variant_id ? master.articleVariants.find((entry) => entry.id === next.variant_id) : undefined;
            next.unit_id = variant?.unit_id || row.unit_id;
            next.unit_name = master.units.find((unit) => unit.id === next.unit_id)?.name || next.unit_name;
        }
    }
    return next;
}
function normalizeCustomers(rows: unknown): Customer[] {
    if (!Array.isArray(rows))
        return [];
    return rows.map((row) => normalizeCustomerRow(row));
}
export function prepareWorkspaceData(db: Partial<RDashDatabase>): RDashDatabase {
    const master = normalizeCatalogMaster(db.master || ({} as Master));
    master.contractors = (master.contractors || []).map(normalizeContractorIdentity);
    const safe = <T,>(xs: T[] | undefined | null): T[] => (Array.isArray(xs) ? xs : []);
    return {
        ...(db as RDashDatabase),
        master,
        customers: normalizeCustomers(db.customers),
        sites: safe(db.sites),
        areas: safe(db.areas),
        contractorBids: safe(db.contractorBids),
        contractorSettlements: safe(db.contractorSettlements),
        drawings: safe(db.drawings),
        executionLogs: safe(db.executionLogs),
        entityFileAttachments: safe(db.entityFileAttachments),
        entityReferenceAssignments: safe(db.entityReferenceAssignments),
        quotations: safe(db.quotations).map((quote) => {
            const scopeLines = safe(quote.scope_lines?.length ? quote.scope_lines : quote.items).map((item) => repairLineItem(item, master));
            return { ...quote, scope_lines: scopeLines, items: scopeLines };
        }),
        boqs: safe(db.boqs).map((boq) => ({ ...boq, items: safe(boq.items).map((item) => repairLineItem(item, master)) })),
        purchaseOrders: safe(db.purchaseOrders).map((po) => ({ ...po, items: safe(po.items).map((item) => repairLineItem(item, master)) })),
        grns: safe(db.grns).map((grn) => ({ ...grn, items: safe(grn.items).map((item) => repairLineItem(item, master)) })),
        dispatches: safe(db.dispatches).map((dispatch) => ({ ...dispatch, items: safe(dispatch.items).map((item) => repairLineItem(item, master)) })),
        inventory: safe(db.inventory).map((item) => ({ ...item, article_id: item.article_id && master.articles.some((article) => article.id === item.article_id) ? item.article_id : undefined, unit_id: item.unit_id && master.units.some((unit) => unit.id === item.unit_id) ? item.unit_id : undefined })),
        stockMovements: safe(db.stockMovements).map((item) => ({ ...item, article_id: item.article_id && master.articles.some((article) => article.id === item.article_id) ? item.article_id : undefined })),
    };
}
type CatalogIssue = {
    severity: "error" | "warning";
    message: string;
};
export function getCatalogIssues(master: Master): CatalogIssue[] {
    const issues: CatalogIssue[] = [];
    const units = new Set(master.units.map((unit) => unit.id));
    const categories = new Set(master.workCategories.map((category) => category.id));
    const scopeLines = new Set(master.workSubcategories.map((item) => item.id));
    const articles = new Set(master.articles.map((article) => article.id));
    const maps = new Set(master.subcategoryArticleMap.map((row) => row.id));
    const variants = new Set(master.articleVariants.map((variant) => variant.id));
    const categoryNames = new Set<string>();
    master.workCategories.forEach((category) => {
        const key = normalizeCatalogName(category.name);
        if (!key)
            issues.push({ severity: "error", message: "A work category has no name." });
        if (categoryNames.has(key))
            issues.push({ severity: "error", message: `Duplicate work category: ${category.name}.` });
        categoryNames.add(key);
    });
    const workNames = new Set<string>();
    const workNamesAcrossCategories = new Map<string, WorkSubcategory[]>();
    master.workSubcategories.forEach((item) => {
        if (item.id.startsWith("deleted-subcategory:")) return;
        const normalizedWorkName = normalizeCatalogName(item.name);
        const keys = workSubcategoryCategoryIds(item).map((id) => `${id}:${normalizedWorkName}`);
        workNamesAcrossCategories.set(normalizedWorkName, [...(workNamesAcrossCategories.get(normalizedWorkName) || []), item]);
        if (workSubcategoryCategoryIds(item).some((id) => !categories.has(id)))
            issues.push({ severity: "error", message: `Submodule ${item.name} has no valid category.` });
        if (!item.unit_id || !units.has(item.unit_id))
            issues.push({ severity: "error", message: `Submodule ${item.name} has an invalid unit.` });
        const workTypeNames = new Set<string>();
        for (const workType of workTypesForSubcategory(item)) {
            const workTypeName = normalizeCatalogName(workType.name);
            if (!workTypeName)
                issues.push({ severity: "error", message: `Submodule ${item.name} has an unnamed work type.` });
            if (workTypeNames.has(workTypeName))
                issues.push({ severity: "error", message: `Submodule ${item.name} contains duplicate work type ${workType.name}.` });
            if (!workType.unit_id || !units.has(workType.unit_id))
                issues.push({ severity: "error", message: `Work type ${workType.name} in ${item.name} has an invalid unit.` });
            workTypeNames.add(workTypeName);
        }
        if (keys.some((key) => workNames.has(key)))
            issues.push({ severity: "error", message: `Duplicate submodule in one category: ${item.name}.` });
        keys.forEach((key) => workNames.add(key));
    });
    for (const rows of workNamesAcrossCategories.values()) {
        if (rows.length < 2 || new Set(rows.map((row) => row.category_id)).size < 2) continue;
        const categoryLabels = [...new Set(rows.map((row) => master.workCategories.find((category) => category.id === row.category_id)?.name || row.category_id))];
        issues.push({ severity: "warning", message: `Review shared service identity: ${rows[0].name} appears under ${categoryLabels.join(" and ")}. Merge only if the business meaning and rates are the same.` });
    }
    const articleNames = new Set<string>();
    master.articles.forEach((article) => {
        const key = article.normalized_name || normalizeCatalogName(article.name);
        if (!article.default_unit_id || !units.has(article.default_unit_id))
            issues.push({ severity: "error", message: `Article ${article.name} has an invalid default unit.` });
        if (articleNames.has(key))
            issues.push({ severity: "error", message: `Duplicate canonical article: ${article.name}.` });
        articleNames.add(key);
    });
    const mapKeys = new Set<string>();
    master.subcategoryArticleMap.forEach((row) => {
        if (!scopeLines.has(row.work_required_id))
            issues.push({ severity: "error", message: `Scoped material ${row.id} has no valid submodule.` });
        if (!articles.has(row.article_id))
            issues.push({ severity: "error", message: `Scoped material ${row.id} has no valid canonical article.` });
        if (!units.has(row.unit_id))
            issues.push({ severity: "error", message: `Scoped material ${row.id} has an invalid unit.` });
        const key = `${row.work_required_id}:${row.article_id}`;
        if (mapKeys.has(key))
            issues.push({ severity: "error", message: "One submodule contains the same canonical material twice." });
        mapKeys.add(key);
    });
    const variantKeys = new Set<string>();
    master.articleVariants.forEach((variant) => {
        if (!articles.has(variant.article_id))
            issues.push({ severity: "error", message: `Variant ${variant.name} has no valid canonical article.` });
        if (variant.unit_id && !units.has(variant.unit_id))
            issues.push({ severity: "error", message: `Variant ${variant.name} has an invalid unit.` });
        const key = `${variant.article_id}:${normalizeCatalogName(variant.name)}`;
        if (variantKeys.has(key))
            issues.push({ severity: "error", message: `Duplicate variant: ${variant.name}.` });
        variantKeys.add(key);
    });
    master.vendorRates.forEach((rate) => {
        if (!articles.has(rate.article_id))
            issues.push({ severity: "error", message: `Vendor rate ${rate.id} points to a missing article.` });
        if (rate.variant_id && !variants.has(rate.variant_id))
            issues.push({ severity: "error", message: `Vendor rate ${rate.id} points to a missing variant.` });
        if (rate.variant_id) {
            const variant = master.articleVariants.find((row) => row.id === rate.variant_id);
            if (variant && variant.article_id !== rate.article_id)
                issues.push({ severity: "error", message: `Vendor rate ${rate.id} variant belongs to a different article.` });
        }
    });
    return issues;
}
export const catalogCounts = {
    categories: raw.length,
    scopeLines: raw.reduce((sum, category) => sum + category.items.length, 0),
    sourceMaterialRows: raw.reduce((sum, category) => sum + category.items.reduce((inner, item) => inner + (item.mats || []).length, 0), 0),
};
