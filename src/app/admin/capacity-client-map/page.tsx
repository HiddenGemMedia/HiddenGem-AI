import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole } from "@/lib/roles";
import CapacityClientMapSection from "@/components/admin/CapacityClientMapSection";

// The Asana-board-to-client map (CAPACITY_SCHEMA.md table 8), on its own page
// beside /admin/capacity-people and for the same reasons: ApiAdminView is over a
// thousand lines and shared with other work in flight, and this is a screen
// opened when a mapping needs deciding rather than every day.

export const metadata = { title: "Asana boards to clients - HiddenGem AI" };
export const dynamic = "force-dynamic";

export default async function CapacityClientMapPage() {
  // Identity from the middleware-verified session header, never from anything the
  // browser can set. Fails CLOSED: any throw is a redirect, not a render.
  //
  // Super-admin and up, matching /api/v1/admin/capacity-client-map. A row in this
  // table decides whose load a board's work counts against, which moves weight
  // between account managers on a management board. The page gate is not the
  // security boundary on its own - the route re-checks the same header on every
  // request, which is this codebase's stated rule in internal-access.ts.
  let allowed = false;
  try {
    const { email } = await getVerifiedIdentity();
    const role = await getRole(email);
    allowed = role === "owner" || role === "super_admin";
  } catch {
    allowed = false;
  }
  if (!allowed) redirect("/");

  return (
    <div className="min-h-screen bg-[#f6f8fc] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* slate-600, not slate-500. This link sits on the page's bg-[#f6f8fc]
            rather than on a white panel, and slate-500 there is 4.48:1 by exact
            arithmetic against WCAG 2.2 AA's 4.5:1 - under the bar, not over it.
            slate-600 is 7.13:1. */}
        <Link
          href="/admin"
          className="inline-flex min-h-[24px] items-center gap-1.5 text-[13px] font-medium text-slate-600 transition-colors hover:text-[#2f66e5]"
        >
          <span aria-hidden="true">&larr;</span> Admin
        </Link>
        <CapacityClientMapSection />
      </div>
    </div>
  );
}
