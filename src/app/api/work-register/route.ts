import { NextRequest, NextResponse } from "next/server";

import { requireSession } from "@/lib/rdash/server/auth";
import { getSupabaseAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const WORKSPACE_ID = String(process.env.UC_WORKSPACE_ID || "default").trim() || "default";
const MAX_STATE_BYTES = 2 * 1024 * 1024;

type WorkRegisterState = {
  version: number;
  records: unknown[];
  audit: unknown[];
  recoveries: unknown[];
};

const emptyState = (): WorkRegisterState => ({ version: -1, records: [], audit: [], recoveries: [] });

function validState(value: unknown): value is WorkRegisterState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<WorkRegisterState>;
  return Number.isInteger(state.version) && Number(state.version) >= -1
    && Array.isArray(state.records) && Array.isArray(state.audit) && Array.isArray(state.recoveries);
}

async function currentState() {
  const { data, error } = await getSupabaseAdminClient()
    .from("uc_work_register_state")
    .select("revision,state")
    .eq("workspace_id", WORKSPACE_ID)
    .maybeSingle();

  if (error) throw new Error(`Work Register storage failed: ${error.message}`);
  const state = data?.state;
  return validState(state) ? state : emptyState();
}

function actorPayload(user: Awaited<ReturnType<typeof requireSession>>) {
  return {
    id: user.staffId || user.userId,
    name: user.name,
    role: user.role,
  };
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireSession(request);
    return NextResponse.json(
      { state: await currentState(), actor: actorPayload(user) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const unauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: unauthorized ? "Authentication is required." : "Work Register could not be loaded." },
      { status: unauthorized ? 401 : 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireSession(request);
    const body = await request.json() as { expectedVersion?: unknown; state?: unknown };
    const expectedVersion = Number(body.expectedVersion);

    if (!Number.isInteger(expectedVersion) || expectedVersion < -1 || !validState(body.state)
      || body.state.version !== expectedVersion + 1) {
      return NextResponse.json({ error: "The Work Register update is invalid." }, { status: 400 });
    }
    if (Buffer.byteLength(JSON.stringify(body.state), "utf8") > MAX_STATE_BYTES) {
      return NextResponse.json({ error: "The Work Register is too large to save." }, { status: 413 });
    }

    const admin = getSupabaseAdminClient();
    const row = {
      workspace_id: WORKSPACE_ID,
      revision: body.state.version,
      state: body.state,
      updated_by: user.staffId || user.userId,
      updated_at: new Date().toISOString(),
    };

    if (expectedVersion === -1) {
      const { error } = await admin.from("uc_work_register_state").insert(row);
      if (!error) return NextResponse.json({ state: body.state, actor: actorPayload(user) });
      if (error.code !== "23505") throw new Error(error.message);
    } else {
      const { data, error } = await admin
        .from("uc_work_register_state")
        .update(row)
        .eq("workspace_id", WORKSPACE_ID)
        .eq("revision", expectedVersion)
        .select("state")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (data && validState(data.state)) {
        return NextResponse.json({ state: data.state, actor: actorPayload(user) });
      }
    }

    return NextResponse.json(
      { error: "A teammate saved a newer change.", state: await currentState() },
      { status: 409 },
    );
  } catch (error) {
    const unauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: unauthorized ? "Authentication is required." : "Work Register could not be saved." },
      { status: unauthorized ? 401 : 500 },
    );
  }
}
