import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();

  // PostgREST caps responses at 1000 rows, which silently truncated tenants
  // with more contacts to their oldest 1000. Keyset-paginate (order by id,
  // resume after the last id — same pattern as admin/roi-export) until
  // exhausted, then sort by created_at to preserve the response ordering.
  type ContactRow = {
    id: string;
    name: string | null;
    role: string | null;
    email: string | null;
    phone: string | null;
    created_at: string | null;
    updated_at: string | null;
  };
  const PAGE = 1000;
  const contacts: ContactRow[] = [];
  let afterId: string | null = null;
  for (;;) {
    let q = db
      .from("client_contacts")
      .select("id, name, role, email, phone, created_at, updated_at")
      .eq("tenant_id", id)
      .order("id")
      .limit(PAGE);
    if (afterId) q = q.gt("id", afterId);
    const { data, error } = await q;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const batch = (data ?? []) as ContactRow[];
    contacts.push(...batch);
    if (batch.length < PAGE) break;
    afterId = batch[batch.length - 1].id;
  }
  contacts.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));

  return NextResponse.json({ contacts });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = await req.json();
  const { name, role, email, phone } = body;
  if (!name?.trim()) return NextResponse.json({ error: "Name is required" }, { status: 400 });

  const db = getServiceClient();
  const { data, error } = await db
    .from("client_contacts")
    .insert({ tenant_id: id, name: name.trim(), role: role?.trim() || null, email: email?.trim() || null, phone: phone?.trim() || null })
    .select("id, name, role, email, phone, created_at, updated_at")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ contact: data }, { status: 201 });
}
