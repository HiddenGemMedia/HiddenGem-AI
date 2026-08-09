import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { listChatAccess, setChatAccess, removeChatAccess } from "@/lib/chat-access";

// Chat access management is admin-and-up (per Leshan 2026-08-09: admin tier
// = API Keys, Chat Access, Site Command). Agent access stays super-only.
export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ access: await listChatAccess() });
}

export async function POST(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { email, allowed } = await req.json();
  if (!email?.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
  }
  await setChatAccess(email, allowed !== false);
  return NextResponse.json({ access: await listChatAccess() });
}

export async function DELETE(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = req.nextUrl.searchParams.get("email");
  if (!email) return NextResponse.json({ error: "email required" }, { status: 400 });
  await removeChatAccess(email);
  return NextResponse.json({ access: await listChatAccess() });
}
