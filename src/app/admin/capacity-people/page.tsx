import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole } from "@/lib/roles";
import CapacityPeopleSection from "@/components/admin/CapacityPeopleSection";

// The capacity staff registry (PLAN section 7), on its own page rather than as
// another tab inside ApiAdminView.
//
// Chosen over extending ApiAdminView because that file is 1359 lines and is
// being edited by other work in flight; a new tab there is a change to a shared
// file for a screen that is opened a handful of times a year.
//
// It is REACHED from /admin all the same. ApiAdminView renders a link to this
// path beside its tabs, super-admin only, matching the gate below. A screen
// whose entire purpose is entering facts no API can supply is worth nothing if
// the only way in is knowing the URL, and "priced at two lines" is not the same
// as written.

export const metadata = { title: "Capacity staff registry - HiddenGem AI" };
export const dynamic = "force-dynamic";

export default async function CapacityPeoplePage() {
  // Identity from the middleware-verified session header, never from anything
  // the browser can set. Fails CLOSED: any throw is a redirect, not a render.
  //
  // Super-admin and up, matching /api/v1/admin/capacity-people. This table
  // decides which Asana identity each name binds to and whose numbers reach a
  // management board, so it belongs with Agent Access and Permissions rather
  // than with the admin-tier tabs. The page gate is not the security boundary
  // on its own - the route re-checks the same header on every request, which is
  // this codebase's stated rule in internal-access.ts.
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
            slate-600 is 7.13:1. scripts/capacity-registry-proof.ts measures this
            pair out of this file and fails if it moves. */}
        <Link
          href="/admin"
          className="inline-flex min-h-[24px] items-center gap-1.5 text-[13px] font-medium text-slate-600 transition-colors hover:text-[#2f66e5]"
        >
          <span aria-hidden="true">&larr;</span> Admin
        </Link>
        <CapacityPeopleSection />
      </div>
    </div>
  );
}
