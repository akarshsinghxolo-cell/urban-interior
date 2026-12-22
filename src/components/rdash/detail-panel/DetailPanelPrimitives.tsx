"use client";

import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { titleCase } from "@/lib/rdash/format";
import { cn } from "@/lib/utils";

export function SectionTitle({ label, count }: { label: string; count?: number }) {
    return <div className="mb-2 mt-4 flex items-center justify-between"><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>{count != null ? <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">{count}</span> : null}</div>;
}

export function EntityStat({ label, value }: { label: string; value: ReactNode }) {
    return <div className="rounded-lg border border-border bg-muted/30 p-2.5"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p><p className="mt-1 text-sm font-bold text-foreground">{value}</p></div>;
}

export function EntityTabs({ tabs, active, onChange }: { tabs: string[]; active: string; onChange: (tab: string) => void }) {
    return <div className="mb-3 flex gap-1 overflow-x-auto rd-scroll-fade rounded-lg border border-border bg-muted/30 p-1">
      {tabs.map((item) => <button key={item} type="button" onClick={() => onChange(item)} className={cn("whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors", active === item ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-background hover:text-foreground")}>{titleCase(item)}</button>)}
    </div>;
}

export function MetricMini({ label, value }: { label: string; value: ReactNode }) {
    return <div className="rounded-lg border border-border bg-muted/20 p-2 text-center"><p className="text-[10px] uppercase text-muted-foreground">{label}</p><p className="mt-0.5 text-sm font-bold">{value}</p></div>;
}

export function ContextSection({ title, children }: { title: string; children: ReactNode }) {
    return <section className="mt-5"><p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</p><div className="space-y-1">{children}</div></section>;
}

export function EmptyContext({ label }: { label: string }) {
    return <p className="rounded-md border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">{label}</p>;
}

export function LinkedRow({ icon, label, value, onClick }: { icon: ReactNode; label: string; value: string; onClick?: () => void }) {
    return <button type="button" onClick={onClick} disabled={!onClick} className="flex w-full items-center gap-2.5 rounded-md border border-border bg-background px-3 py-2 text-left text-xs transition-colors hover:border-primary/30 hover:bg-accent/40 disabled:cursor-default disabled:opacity-100 disabled:hover:bg-background">
      <span className="text-muted-foreground">{icon}</span>
      <span className="font-medium text-foreground">{label}</span>
      <span className="ml-auto truncate text-muted-foreground">{value}</span>
      {onClick && <ArrowRight className="h-3 w-3 text-muted-foreground"/>}
    </button>;
}
