import { NextRequest, NextResponse } from "next/server";

import {
  ingestWhatsAppWebhook,
  verifyWhatsAppWebhookSignature,
  verifyWhatsAppWebhookToken,
} from "@/lib/whatsapp/server";

export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("hub.mode") || "";
  const token = request.nextUrl.searchParams.get("hub.verify_token") || "";
  const challenge = request.nextUrl.searchParams.get("hub.challenge") || "";
  if (mode !== "subscribe" || !verifyWhatsAppWebhookToken(token)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (!verifyWhatsAppWebhookSignature(rawBody, request.headers.get("x-hub-signature-256"))) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }
  try {
    await ingestWhatsAppWebhook(JSON.parse(rawBody));
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[WhatsApp webhook] processing failed", error);
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
