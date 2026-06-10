import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getServiceClient } from "@/lib/supabase/service";

// admin, super_admin, or owner (or the ADMIN_SECRET script bypass)
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ keyId: string }> }) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { keyId } = await params;
  const db = getServiceClient();
  const { error } = await db.from("api_keys").delete().eq("id", keyId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ deleted: true });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ keyId: string }> }) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { keyId } = await params;
  const { is_active } = await req.json();
  const db = getServiceClient();
  const { data, error } = await db.from("api_keys").update({ is_active }).eq("id", keyId).select("id, is_active").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ key: data });
}
