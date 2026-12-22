import { NextRequest, NextResponse } from "next/server";

import { requireSession } from "@/lib/rdash/server/auth";

export async function POST(request: NextRequest) {
  try {
    const user = await requireSession(request);
    if (user.role !== "Owner") {
      return NextResponse.json({ error: "Only Owner can disconnect the Urban Castle WhatsApp account." }, { status: 403 });
    }
    return NextResponse.json(
      { error: "WhatsApp Cloud API is managed through deployment secrets. Remove those secrets to disconnect it." },
      { status: 409 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not disconnect WhatsApp.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
