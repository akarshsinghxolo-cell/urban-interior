import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("Urban Castle WhatsApp integration", () => {
  test("uses the stateless Cloud API without a process-owned socket dependency", async () => {
    const pkg = JSON.parse(await readFile("package.json", "utf8"));
    const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
    expect(pkg.dependencies?.["@whiskeysockets/baileys"]).toBeUndefined();
    expect(pkg.dependencies?.qrcode).toBeUndefined();
    expect(lock.packages?.[""]?.dependencies?.["@whiskeysockets/baileys"]).toBeUndefined();
  });

  test("keeps Cloud API credentials in server-only deployment secrets", async () => {
    const server = await readFile("src/lib/whatsapp/server.ts", "utf8");

    expect(server).toContain("process.env.WHATSAPP_CLOUD_ACCESS_TOKEN");
    expect(server).toContain("process.env.WHATSAPP_CLOUD_APP_SECRET");
    expect(server).not.toContain('from("uc_whatsapp_auth_state")');
    expect(server).not.toContain("makeWASocket");
  });

  test("keeps management authenticated and exposes only the signed Meta webhook", async () => {
    const pair = await readFile("src/app/api/whatsapp/pair/route.ts", "utf8");
    const disconnect = await readFile("src/app/api/whatsapp/disconnect/route.ts", "utf8");
    const send = await readFile("src/app/api/whatsapp/send/route.ts", "utf8");
    const webhook = await readFile("src/app/api/whatsapp/webhook/route.ts", "utf8");
    const middleware = await readFile("middleware.ts", "utf8");

    for (const source of [pair, disconnect, send]) {
      expect(source).toContain("requireSession(request)");
    }
    expect(pair).toContain('user.role !== "Owner"');
    expect(disconnect).toContain('user.role !== "Owner"');
    expect(webhook).toContain("verifyWhatsAppWebhookSignature");
    expect(webhook).not.toContain("requireSession");
    expect(middleware).toContain('"/api/whatsapp/webhook"');
  });

  test("sends through the provider before committing the canonical communication", async () => {
    const centre = await readFile("src/components/rdash/modules/CommunicationCentreModule.tsx", "utf8");
    const providerIndex = centre.indexOf('fetch("/api/whatsapp/send"');
    const canonicalIndex = centre.indexOf('sendComm({ ...data, channel: composeChannel, status: composeChannel === "whatsapp" ? "sent" : "prepared", id: commSendId })');

    expect(providerIndex).toBeGreaterThan(-1);
    expect(canonicalIndex).toBeGreaterThan(providerIndex);
    expect(centre).toContain("const [commSendId] = React.useState(() => genId(\"cs\"))");
    expect(centre).toContain("await onSend(payload)");
    expect(centre).toContain("asset.sync_status !== \"uploaded\"");
    expect(centre).toContain("<WhatsAppConnectionPanel");
  });

  test("does not carry a WebSocket provider in the Turbopack server bundle", async () => {
    const config = await readFile("next.config.ts", "utf8");
    expect(config).not.toContain("baileys");
  });

  test("keeps WhatsApp provider history module-scoped instead of bloating bootstrap", async () => {
    const centre = await readFile("src/components/rdash/WhatsAppConnectionPanel.tsx", "utf8");
    const bootstrap = await readFile("src/app/api/bootstrap/route.ts", "utf8");

    expect(centre).toContain('fetch("/api/whatsapp/messages?limit=12"');
    expect(centre).not.toContain("EventSource");
    expect(centre).toContain("Connect the WhatsApp Business Cloud API");
    expect(centre).toContain("/api/whatsapp/webhook");
    expect(bootstrap).not.toContain("uc_whatsapp_messages");
    expect(bootstrap).not.toContain("uc_whatsapp_auth_state");
  });

  test("sends uploaded Drive attachments and journals inbound WhatsApp messages", async () => {
    const server = await readFile("src/lib/whatsapp/server.ts", "utf8");

    expect(server).toContain("loadSendableAttachments");
    expect(server).toContain("sendCloudMessage");
    expect(server).toContain('asset.sync_status !== "uploaded"');
    expect(server).toContain('message_type: extracted.messageType');
    expect(server).toContain('direction: "inbound"');
    expect(server).toContain('direction: "outbound"');
    expect(server).toContain("verifyWhatsAppWebhookSignature");
    expect(server).toContain('transport: "cloud_api"');
  });

  test("validates Meta webhook tokens and HMAC signatures", async () => {
    process.env.WHATSAPP_CLOUD_ACCESS_TOKEN = "access";
    process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID = "phone";
    process.env.WHATSAPP_CLOUD_VERIFY_TOKEN = "verify-me";
    process.env.WHATSAPP_CLOUD_APP_SECRET = "app-secret";
    const { verifyWhatsAppWebhookSignature, verifyWhatsAppWebhookToken } = await import("@/lib/whatsapp/server");
    const body = JSON.stringify({ object: "whatsapp_business_account" });
    const signature = `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;

    expect(verifyWhatsAppWebhookToken("verify-me")).toBe(true);
    expect(verifyWhatsAppWebhookToken("wrong")).toBe(false);
    expect(verifyWhatsAppWebhookSignature(body, signature)).toBe(true);
    expect(verifyWhatsAppWebhookSignature(`${body}x`, signature)).toBe(false);
  });
});
