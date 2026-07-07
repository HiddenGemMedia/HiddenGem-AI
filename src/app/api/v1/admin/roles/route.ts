import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isSuperPlus, invalidateRoleCache, OWNER_EMAIL } from "@/lib/roles";

async function list() {
  const { data } = await getOpsDb()
    .from("user_roles")
    .select("email, role, updated_at")
    .order("email", { ascending: true });
  return data ?? [];
}

export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ roles: await list(), owner: OWNER_EMAIL });
}

// Grant or change a role: { email, role: "admin" | "super_admin" }
export async function POST(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { email, role } = await req.json();
  if (!email?.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
  }
  if (!["admin", "super_admin"].includes(role)) {
    return NextResponse.json({ error: "role must be admin or super_admin" }, { status: 400 });
  }
  const e = String(email).trim().toLowerCase();
  if (e === OWNER_EMAIL && role !== "super_admin") {
    return NextResponse.json({ error: "The owner cannot be demoted" }, { status: 403 });
  }

  const { error } = await getOpsDb()
    .from("user_roles")
    .upsert({ email: e, role }, { onConflict: "email" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  invalidateRoleCache();
  return NextResponse.json({ roles: await list(), owner: OWNER_EMAIL });
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const email = req.nextUrl.searchParams.get("email")?.trim().toLowerCase();
  if (!email) return NextResponse.json({ error: "email required" }, { status: 400 });
  if (email === OWNER_EMAIL) {
    return NextResponse.json({ error: "The owner cannot be removed" }, { status: 403 });
  }

  const { error } = await getOpsDb().from("user_roles").delete().eq("email", email);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  invalidateRoleCache();
  return NextResponse.json({ roles: await list(), owner: OWNER_EMAIL });
}
