import { createHmac, timingSafeEqual } from "node:crypto";

import { COLLECTION_TO_TABLE } from "@/lib/rdash/shared-domain-storage";
import { indianWhatsAppDialDigits, sanitizeIndianMobile } from "@/lib/rdash/phone-validation";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

export type WhatsAppConnectionStatus = "disconnected" | "connected" | "degraded" | "error";

export interface WhatsAppAccountSnapshot {
  workspaceId: string;
  status: WhatsAppConnectionStatus;
  paired: boolean;
  provider: "cloud_api";
  phoneNumber?: string;
  displayName?: string;
  connectedAt?: string;
  lastActivityAt?: string;
  lastError?: string;
}

export interface WhatsAppJournalMessage {
  id: string;
  direction: "inbound" | "outbound";
  providerMessageId?: string;
  remoteJid: string;
  customerId?: string;
  commSendId?: string;
  subject?: string;
  body?: string;
  messageType: string;
  status: "received" | "queued" | "sending" | "sent" | "delivered" | "read" | "failed";
  errorMessage?: string;
  sentAt?: string;
  receivedAt?: string;
  createdAt: string;
}

type CloudConfig = {
  accessToken: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
  apiVersion: string;
};

function adminClient(): any {
  return getSupabaseAdminClient() as any;
}

export function whatsappWorkspaceId(): string {
  return process.env.UC_WORKSPACE_ID?.trim() || "default";
}

export function isWhatsAppQaMode(): boolean {
  const url = process.env.SUPABASE_URL || "";
  return url.includes("127.0.0.1:3210") || url.includes("localhost:3210");
}

function cloudConfig(): CloudConfig {
  const config = {
    accessToken: process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() || "",
    phoneNumberId: process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID?.trim() || "",
    verifyToken: process.env.WHATSAPP_CLOUD_VERIFY_TOKEN?.trim() || "",
    appSecret: process.env.WHATSAPP_CLOUD_APP_SECRET?.trim() || "",
    apiVersion: process.env.WHATSAPP_CLOUD_API_VERSION?.trim() || "v27.0",
  };
  if (!config.accessToken || !config.phoneNumberId || !config.verifyToken || !config.appSecret) {
    throw new Error("WhatsApp Cloud API is not configured. Add the four WHATSAPP_CLOUD_* secrets in the deployment settings.");
  }
  if (!/^v\d+\.\d+$/.test(config.apiVersion)) throw new Error("WHATSAPP_CLOUD_API_VERSION must look like v27.0.");
  return config;
}

export function isWhatsAppCloudConfigured(): boolean {
  try {
    cloudConfig();
    return true;
  } catch {
    return false;
  }
}

async function ensureAccountRow(workspaceId = whatsappWorkspaceId()): Promise<void> {
  if (isWhatsAppQaMode()) return;
  const { error } = await adminClient()
    .from("uc_whatsapp_accounts")
    .upsert({ workspace_id: workspaceId, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" });
  if (error) throw new Error(`Could not initialize WhatsApp account state: ${error.message}`);
}

async function patchAccount(patch: Record<string, unknown>, workspaceId = whatsappWorkspaceId()): Promise<void> {
  if (isWhatsAppQaMode()) return;
  await ensureAccountRow(workspaceId);
  const { error } = await adminClient()
    .from("uc_whatsapp_accounts")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("workspace_id", workspaceId);
  if (error) throw new Error(`Could not update WhatsApp connection state: ${error.message}`);
}

export async function getWhatsAppAccountSnapshot(
  workspaceId = whatsappWorkspaceId(),
): Promise<WhatsAppAccountSnapshot> {
  if (isWhatsAppQaMode()) {
    return { workspaceId, status: "disconnected", paired: false, provider: "cloud_api" };
  }
  await ensureAccountRow(workspaceId);
  const { data, error } = await adminClient()
    .from("uc_whatsapp_accounts")
    .select("status,phone_number,display_name,connected_at,last_activity_at,last_error")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(`Could not read WhatsApp connection state: ${error.message}`);

  const configured = isWhatsAppCloudConfigured();
  const failed = data?.status === "error" || data?.status === "degraded";
  return {
    workspaceId,
    provider: "cloud_api",
    paired: configured,
    status: configured ? (failed ? "degraded" : "connected") : "disconnected",
    phoneNumber: process.env.WHATSAPP_CLOUD_DISPLAY_PHONE?.trim() || data?.phone_number || undefined,
    displayName: process.env.WHATSAPP_CLOUD_DISPLAY_NAME?.trim() || data?.display_name || undefined,
    connectedAt: data?.connected_at || undefined,
    lastActivityAt: data?.last_activity_at || undefined,
    lastError: configured ? data?.last_error || undefined : "WhatsApp Cloud API secrets are not configured.",
  };
}

async function customerForId(customerId: string, workspaceId: string): Promise<any> {
  const { data, error } = await adminClient()
    .from("entity_customers")
    .select("id,data")
    .eq("workspace_id", workspaceId)
    .eq("id", customerId)
    .maybeSingle();
  if (error) throw new Error(`Could not load customer for WhatsApp: ${error.message}`);
  if (!data) throw new Error("Customer not found.");
  return data;
}

async function customerIdForPhone(phone: string, workspaceId: string): Promise<string | undefined> {
  const canonicalPhone = sanitizeIndianMobile(phone);
  if (!canonicalPhone) return undefined;
  const { data, error } = await adminClient()
    .from("entity_customers")
    .select("id,data")
    .eq("workspace_id", workspaceId)
    .limit(1000);
  if (error) return undefined;
  return (data || []).find((row: any) => {
    const customer = row.data || {};
    return [customer.whatsapp, customer.phone, customer.alternate_phone]
      .filter(Boolean)
      .some((value: string) => sanitizeIndianMobile(value) === canonicalPhone);
  })?.id;
}

function cloudMessageBody(message: any): { body?: string; messageType: string } {
  const type = typeof message?.type === "string" ? message.type : "unknown";
  if (type === "text") return { body: message.text?.body, messageType: "text" };
  if (type === "image") return { body: message.image?.caption || "[Image]", messageType: "image" };
  if (type === "video") return { body: message.video?.caption || "[Video]", messageType: "video" };
  if (type === "document") return { body: message.document?.caption || message.document?.filename || "[Document]", messageType: "document" };
  if (type === "audio") return { body: "[Voice/audio message]", messageType: "audio" };
  if (type === "sticker") return { body: "[Sticker]", messageType: "sticker" };
  if (type === "location") return { body: "[Location]", messageType: "location" };
  return { body: "[WhatsApp message]", messageType: type };
}

async function journalInboundMessage(message: any, workspaceId: string): Promise<void> {
  const providerMessageId = typeof message?.id === "string" ? message.id : "";
  const from = typeof message?.from === "string" ? message.from : "";
  if (!providerMessageId || !from) return;
  const extracted = cloudMessageBody(message);
  const receivedAt = new Date(Number(message.timestamp || 0) * 1000 || Date.now()).toISOString();
  const { error } = await adminClient().from("uc_whatsapp_messages").insert({
    workspace_id: workspaceId,
    provider_message_id: providerMessageId,
    direction: "inbound",
    remote_jid: from,
    customer_id: await customerIdForPhone(from, workspaceId) || null,
    body: extracted.body || null,
    message_type: extracted.messageType,
    status: "received",
    received_at: receivedAt,
    metadata: { transport: "cloud_api" },
    updated_at: new Date().toISOString(),
  });
  if (error && error.code !== "23505") throw new Error(`Could not journal inbound WhatsApp message: ${error.message}`);
}

async function applyDeliveryStatus(status: any, workspaceId: string): Promise<void> {
  const providerMessageId = typeof status?.id === "string" ? status.id : "";
  const nextStatus = ["sent", "delivered", "read", "failed"].includes(status?.status) ? status.status : null;
  if (!providerMessageId || !nextStatus) return;
  const errorMessage = nextStatus === "failed"
    ? status.errors?.map((entry: any) => entry?.title || entry?.message).filter(Boolean).join("; ") || "WhatsApp delivery failed."
    : null;
  await adminClient()
    .from("uc_whatsapp_messages")
    .update({ status: nextStatus, error_message: errorMessage, updated_at: new Date().toISOString() })
    .eq("workspace_id", workspaceId)
    .eq("direction", "outbound")
    .eq("provider_message_id", providerMessageId);
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyWhatsAppWebhookToken(token: string): boolean {
  return safeEqual(token, cloudConfig().verifyToken);
}

export function verifyWhatsAppWebhookSignature(rawBody: string, signature: string | null): boolean {
  if (!signature?.startsWith("sha256=")) return false;
  const expected = `sha256=${createHmac("sha256", cloudConfig().appSecret).update(rawBody).digest("hex")}`;
  return safeEqual(signature, expected);
}

export async function ingestWhatsAppWebhook(payload: any): Promise<void> {
  const workspaceId = whatsappWorkspaceId();
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      if (change?.field !== "messages") continue;
      for (const message of change.value?.messages || []) await journalInboundMessage(message, workspaceId);
      for (const status of change.value?.statuses || []) await applyDeliveryStatus(status, workspaceId);
    }
  }
  await patchAccount({ status: "connected", last_activity_at: new Date().toISOString(), last_error: null }, workspaceId);
}

async function loadSendableAttachments(sourceAttachmentIds: string[] | undefined, workspaceId: string) {
  const ids = [...new Set((sourceAttachmentIds || []).filter(Boolean))];
  if (!ids.length) return [] as Array<{ url: string; mimeType: string; fileName: string; caption?: string }>;

  const { data: attachmentRows, error: attachmentError } = await adminClient()
    .from(COLLECTION_TO_TABLE.entityFileAttachments)
    .select("id,data")
    .eq("workspace_id", workspaceId)
    .eq("collection", "entityFileAttachments")
    .in("id", ids);
  if (attachmentError) throw new Error(`Could not load WhatsApp attachments: ${attachmentError.message}`);
  if ((attachmentRows || []).length !== ids.length) throw new Error("One or more communication attachments no longer exist.");

  const assetIds = [...new Set((attachmentRows || []).map((row: any) => row.data?.file_asset_id).filter(Boolean))];
  const { data: assetRows, error: assetError } = await adminClient()
    .from("entity_master_fileAssets")
    .select("id,data")
    .eq("workspace_id", workspaceId)
    .in("id", assetIds);
  if (assetError) throw new Error(`Could not load WhatsApp file assets: ${assetError.message}`);

  const assetsById = new Map((assetRows || []).map((row: any) => [row.id, row.data || {}]));
  return (attachmentRows || []).map((row: any) => {
    const attachment = row.data || {};
    const asset: any = assetsById.get(attachment.file_asset_id);
    if (!asset || asset.sync_status !== "uploaded") throw new Error("WhatsApp attachments must finish uploading to Google Drive before sending.");
    if (!asset.google_file_id) throw new Error(`WhatsApp cannot send “${asset.file_name || "attachment"}” because it has no Google Drive file ID.`);
    return {
      url: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(asset.google_file_id)}`,
      mimeType: asset.mime_type || "application/octet-stream",
      fileName: asset.file_name || "attachment",
      caption: attachment.caption || undefined,
    };
  });
}

async function reserveOutboundSend(input: {
  workspaceId: string;
  commSendId: string;
  customerId: string;
  remoteJid: string;
  subject: string;
  body?: string;
  sourceAttachmentIds?: string[];
}) {
  const now = new Date().toISOString();
  const { error } = await adminClient().from("uc_whatsapp_messages").insert({
    workspace_id: input.workspaceId,
    direction: "outbound",
    remote_jid: input.remoteJid,
    customer_id: input.customerId,
    comm_send_id: input.commSendId,
    subject: input.subject || null,
    body: input.body || null,
    message_type: "text",
    status: "sending",
    metadata: { sourceAttachmentIds: input.sourceAttachmentIds || [], attachmentProviderMessageIds: [], transport: "cloud_api" },
    updated_at: now,
  });
  if (!error) return null;
  if (error.code !== "23505") throw new Error(`Could not reserve the WhatsApp send: ${error.message}`);

  const { data: existing, error: existingError } = await adminClient()
    .from("uc_whatsapp_messages")
    .select("provider_message_id,remote_jid,status,sent_at,metadata")
    .eq("workspace_id", input.workspaceId)
    .eq("direction", "outbound")
    .eq("comm_send_id", input.commSendId)
    .maybeSingle();
  if (existingError || !existing) throw new Error("This WhatsApp send is already reserved and cannot be sent again.");
  if (["sent", "delivered", "read"].includes(existing.status)) {
    return {
      providerMessageId: existing.provider_message_id || undefined,
      attachmentProviderMessageIds: Array.isArray(existing.metadata?.attachmentProviderMessageIds) ? existing.metadata.attachmentProviderMessageIds : [],
      remoteJid: existing.remote_jid,
      sentAt: existing.sent_at,
      idempotent: true,
    };
  }
  throw new Error("This WhatsApp send is already in progress or has an uncertain delivery state. It was not sent again.");
}

async function markOutboundSendFailed(workspaceId: string, commSendId: string, error: unknown): Promise<void> {
  await adminClient()
    .from("uc_whatsapp_messages")
    .update({
      status: "failed",
      error_message: error instanceof Error ? error.message : "WhatsApp delivery failed.",
      updated_at: new Date().toISOString(),
    })
    .eq("workspace_id", workspaceId)
    .eq("direction", "outbound")
    .eq("comm_send_id", commSendId);
}

async function sendCloudMessage(to: string, message: Record<string, unknown>): Promise<string> {
  const config = cloudConfig();
  const response = await fetch(`https://graph.facebook.com/${config.apiVersion}/${encodeURIComponent(config.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, ...message }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as any;
  if (!response.ok) throw new Error(payload?.error?.message || `WhatsApp Cloud API returned ${response.status}.`);
  const id = payload?.messages?.[0]?.id;
  if (typeof id !== "string" || !id) throw new Error("WhatsApp Cloud API did not return a message ID.");
  return id;
}

export async function sendWhatsAppMessage(input: {
  customerId: string;
  subject: string;
  body?: string;
  sourceAttachmentIds?: string[];
  commSendId: string;
}) {
  if (isWhatsAppQaMode()) throw new Error("WhatsApp sending is disabled in local QA mode.");
  cloudConfig();
  const workspaceId = whatsappWorkspaceId();
  const customer = (await customerForId(input.customerId, workspaceId)).data || {};
  const recipient = customer.whatsapp || customer.phone;
  if (!recipient) throw new Error("This customer has no WhatsApp or phone number.");
  const dialDigits = indianWhatsAppDialDigits(recipient);
  const attachments = await loadSendableAttachments(input.sourceAttachmentIds, workspaceId);

  const existingSend = await reserveOutboundSend({
    workspaceId,
    commSendId: input.commSendId,
    customerId: input.customerId,
    remoteJid: dialDigits,
    subject: input.subject,
    body: input.body,
    sourceAttachmentIds: input.sourceAttachmentIds,
  });
  if (existingSend) return existingSend;

  try {
    const text = [input.subject?.trim(), input.body?.trim()].filter(Boolean).join("\n\n") || "Urban Castle";
    const providerMessageId = await sendCloudMessage(dialDigits, { type: "text", text: { body: text, preview_url: false } });
    const attachmentProviderMessageIds: string[] = [];
    for (const attachment of attachments) {
      const type = attachment.mimeType.startsWith("image/") ? "image"
        : attachment.mimeType.startsWith("video/") ? "video"
          : attachment.mimeType.startsWith("audio/") ? "audio"
            : "document";
      const media: Record<string, string> = { link: attachment.url };
      if (type !== "audio") media.caption = attachment.caption || attachment.fileName;
      if (type === "document") media.filename = attachment.fileName;
      attachmentProviderMessageIds.push(await sendCloudMessage(dialDigits, { type, [type]: media }));
    }

    const now = new Date().toISOString();
    const { error } = await adminClient()
      .from("uc_whatsapp_messages")
      .update({
        provider_message_id: providerMessageId,
        status: "sent",
        error_message: null,
        metadata: { sourceAttachmentIds: input.sourceAttachmentIds || [], attachmentProviderMessageIds, transport: "cloud_api" },
        sent_at: now,
        updated_at: now,
      })
      .eq("workspace_id", workspaceId)
      .eq("direction", "outbound")
      .eq("comm_send_id", input.commSendId);
    if (error) throw new Error(`WhatsApp sent, but Urban Castle could not finalize its journal: ${error.message}`);
    await patchAccount({ status: "connected", connected_at: now, last_activity_at: now, last_error: null }, workspaceId);
    return { providerMessageId, attachmentProviderMessageIds, remoteJid: dialDigits, sentAt: now };
  } catch (error) {
    await markOutboundSendFailed(workspaceId, input.commSendId, error);
    await patchAccount({ status: "degraded", last_error: error instanceof Error ? error.message : "WhatsApp delivery failed." }, workspaceId).catch(() => undefined);
    throw error;
  }
}

export async function disconnectWhatsApp(): Promise<void> {
  throw new Error("WhatsApp Cloud API is managed through deployment secrets. Remove those secrets to disconnect it.");
}

export async function listWhatsAppMessages(limit = 50): Promise<WhatsAppJournalMessage[]> {
  if (isWhatsAppQaMode()) return [];
  const workspaceId = whatsappWorkspaceId();
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit || 50)));
  const { data, error } = await adminClient()
    .from("uc_whatsapp_messages")
    .select("id,direction,provider_message_id,remote_jid,customer_id,comm_send_id,subject,body,message_type,status,error_message,sent_at,received_at,created_at")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(safeLimit);
  if (error) throw new Error(`Could not load WhatsApp message journal: ${error.message}`);
  return (data || []).map((row: any) => ({
    id: row.id,
    direction: row.direction,
    providerMessageId: row.provider_message_id || undefined,
    remoteJid: row.remote_jid,
    customerId: row.customer_id || undefined,
    commSendId: row.comm_send_id || undefined,
    subject: row.subject || undefined,
    body: row.body || undefined,
    messageType: row.message_type,
    status: row.status,
    errorMessage: row.error_message || undefined,
    sentAt: row.sent_at || undefined,
    receivedAt: row.received_at || undefined,
    createdAt: row.created_at,
  }));
}
