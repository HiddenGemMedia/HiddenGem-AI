import { NextRequest, NextResponse } from "next/server";
import { listAgentAccess, setAgentAccess, removeAgentAccess } from "@/lib/agent-access";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET;
  return !!secret && req.headers.get("X-Admin-Secret") === secret;
}

export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ access: await listAgentAccess() });
}

export async function POST(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { email, allowed } = await req.json();
  if (!email?.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
  }
  await setAgentAccess(email, allowed !== false);
  return NextResponse.json({ access: await listAgentAccess() });
}

export async function DELETE(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = req.nextUrl.searchParams.get("email");
  if (!email) return NextResponse.json({ error: "email required" }, { status: 400 });
  await removeAgentAccess(email);
  return NextResponse.json({ access: await listAgentAccess() });
}
