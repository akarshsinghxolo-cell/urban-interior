import { NextRequest, NextResponse } from "next/server";

import { requireSession } from "@/lib/rdash/server/auth";

export async function GET(request: NextRequest) {
  await requireSession(request);
  return NextResponse.json(
    { error: "Live device sockets were replaced by the WhatsApp Cloud API webhook." },
    { status: 410 },
  );
}
