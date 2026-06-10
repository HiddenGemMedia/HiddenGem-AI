import { NextRequest, NextResponse } from "next/server";
import { isSuperPlus } from "@/lib/roles";
import { listAgentAccess, setAgentAccess, removeAgentAccess } from "@/lib/agent-access";

// Agent access management is super-admin-and-up only
export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ access: await listAgentAccess() });
}

export async function POST(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { email, allowed } = await req.json();
  if (!email?.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
  }
  await setAgentAccess(email, allowed !== false);
  return NextResponse.json({ access: await listAgentAccess() });
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = req.nextUrl.searchParams.get("email");
  if (!email) return NextResponse.json({ error: "email required" }, { status: 400 });
  await removeAgentAccess(email);
  return NextResponse.json({ access: await listAgentAccess() });
}
