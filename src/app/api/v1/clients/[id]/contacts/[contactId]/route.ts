import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; contactId: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, contactId } = await params;
  const { name, role, email, phone } = await req.json();
  if (!name?.trim()) return NextResponse.json({ error: "Name is required" }, { status: 400 });

  const db = getServiceClient();
  const { data, error } = await db
    .from("client_contacts")
    .update({ name: name.trim(), role: role?.trim() || null, email: email?.trim() || null, phone: phone?.trim() || null, updated_at: new Date().toISOString() })
    .eq("id", contactId)
    .eq("tenant_id", id)
    .select("id, name, role, email, phone, created_at, updated_at")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ contact: data });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; contactId: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, contactId } = await params;
  const db = getServiceClient();
  const { error } = await db
    .from("client_contacts")
    .delete()
    .eq("id", contactId)
    .eq("tenant_id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}
