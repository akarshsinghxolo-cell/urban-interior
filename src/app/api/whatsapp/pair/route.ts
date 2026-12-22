import { NextRequest, NextResponse } from "next/server";

import { requireSession } from "@/lib/rdash/server/auth";
import { getWhatsAppAccountSnapshot } from "@/lib/whatsapp/server";

export async function GET(request: NextRequest) {
  const user = await requireSession(request);
  if (user.role !== "Owner") {
    return NextResponse.json({ error: "Only Owner can configure the Urban Castle WhatsApp account." }, { status: 403 });
  }
  const account = await getWhatsAppAccountSnapshot();
  return NextResponse.json(
    { account, error: "WhatsApp now uses the Cloud API. Configure it with server-side deployment secrets instead of a linked-device QR code." },
    { status: account.paired ? 200 : 409 },
  );
}
