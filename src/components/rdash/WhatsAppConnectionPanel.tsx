"use client";

import * as React from "react";
import { Cloud, Loader2, MessageCircle, RefreshCw, WifiOff } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type AccountSnapshot = {
  status: "disconnected" | "connected" | "degraded" | "error";
  paired: boolean;
  provider: "cloud_api";
  phoneNumber?: string;
  displayName?: string;
  lastActivityAt?: string;
  lastError?: string;
};

type JournalMessage = {
  id: string;
  direction: "inbound" | "outbound";
  remoteJid: string;
  customerId?: string;
  subject?: string;
  body?: string;
  messageType: string;
  status: string;
  sentAt?: string;
  receivedAt?: string;
  createdAt: string;
};

export function WhatsAppConnectionPanel({
  isOwner,
  customers,
  onOpenCustomer,
}: {
  isOwner: boolean;
  customers: Array<{ id: string; name: string }>;
  onOpenCustomer: (customerId: string) => void;
}) {
  const [account, setAccount] = React.useState<AccountSnapshot | null>(null);
  const [messages, setMessages] = React.useState<JournalMessage[]>([]);
  const [refreshing, setRefreshing] = React.useState(false);
  const customerNames = React.useMemo(() => new Map(customers.map((customer) => [customer.id, customer.name])), [customers]);

  const refresh = React.useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const [statusResponse, messageResponse] = await Promise.all([
        fetch("/api/whatsapp/status", { cache: "no-store" }),
        fetch("/api/whatsapp/messages?limit=12", { cache: "no-store" }),
      ]);
      if (!statusResponse.ok) throw new Error((await statusResponse.json().catch(() => ({}))).error || "Could not load WhatsApp status.");
      setAccount(((await statusResponse.json()) as { account: AccountSnapshot }).account);
      if (messageResponse.ok) setMessages(((await messageResponse.json()) as { messages?: JournalMessage[] }).messages || []);
    } catch (error) {
      if (!quiet) toast.error(error instanceof Error ? error.message : "Could not refresh WhatsApp.");
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => void refresh(true), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const configured = Boolean(account?.paired);
  const healthy = configured && account?.status === "connected";

  return (
    <section className="rounded-[var(--panel-radius)] border border-border bg-card shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border bg-muted/20 px-4 py-3">
        <div className="flex items-start gap-2.5">
          <span className={cn(
            "mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg border",
            healthy ? "border-success/20 bg-success/10 text-success" : "border-border bg-muted text-muted-foreground",
          )}>
            {healthy ? <MessageCircle className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
          </span>
          <div>
            <p className="text-sm font-bold">Urban Castle WhatsApp</p>
            <p className="text-[11px] text-muted-foreground">{healthy ? "Cloud API · ready" : "Cloud API · setup required"}</p>
            {account?.displayName && <p className="mt-0.5 text-[11px] font-medium">{account.displayName}{account.phoneNumber ? ` · +${account.phoneNumber}` : ""}</p>}
            {account?.lastError && <p className="mt-1 max-w-xl text-[10px] text-destructive">{account.lastError}</p>}
          </div>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
          Refresh
        </Button>
      </div>

      {!configured && (
        <div className="border-b border-border px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="text-xs">
              <p className="font-semibold">{isOwner ? "Connect the WhatsApp Business Cloud API" : "WhatsApp setup is pending"}</p>
              <p className="mt-1 leading-relaxed text-muted-foreground">
                {isOwner
                  ? "Add the Cloud API access token, phone-number ID, webhook verification token, and app secret in the deployment settings. Register /api/whatsapp/webhook as the Meta webhook URL."
                  : "The Owner must finish the WhatsApp Business Cloud API setup before staff can send messages."}
              </p>
            </div>
          </div>
        </div>
      )}

      <div>
        <div className="flex items-center justify-between border-b border-border px-4 py-2">
          <p className="text-xs font-semibold">WhatsApp provider journal</p>
          <span className="text-[10px] text-muted-foreground">{messages.length} recent</span>
        </div>
        {messages.length === 0 ? (
          <div className="px-4 py-5 text-center text-[11px] text-muted-foreground">No provider messages recorded yet.</div>
        ) : (
          <div className="divide-y divide-border">
            {messages.map((message) => {
              const customerName = message.customerId ? customerNames.get(message.customerId) : undefined;
              return (
                <button
                  key={message.id}
                  type="button"
                  disabled={!message.customerId}
                  onClick={() => message.customerId && onOpenCustomer(message.customerId)}
                  className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-accent/30 disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <span className={cn(
                    "mt-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase",
                    message.direction === "inbound" ? "bg-success/10 text-success" : "bg-primary/10 text-primary",
                  )}>{message.direction === "inbound" ? "IN" : "OUT"}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{customerName || message.remoteJid}</p>
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">{message.body || message.subject || `[${message.messageType}]`}</p>
                  </div>
                  <span className="shrink-0 text-[9px] text-muted-foreground">{new Date(message.receivedAt || message.sentAt || message.createdAt).toLocaleString()}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
