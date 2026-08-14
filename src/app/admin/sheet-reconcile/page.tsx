import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole } from "@/lib/roles";
import SheetReconcileSection from "@/components/admin/SheetReconcileSection";

// Where the CRM sheet and the platform disagree, on its own page rather than as
// another tab inside ApiAdminView - the same choice /admin/capacity-people made,
// for the same reason: that file is already long and this screen is opened
// occasionally, not daily.
//
// It is REACHED from /admin all the same. ApiAdminView renders a link to this
// path beside its tabs, super-admin only, matching the gate below and the
// route's. A report nobody can find is not a report.

export const metadata = { title: "Sheet reconciliation - HiddenGem AI" };
export const dynamic = "force-dynamic";

export default async function SheetReconcilePage() {
  // Identity from the middleware-verified session header, never from anything
  // the browser can set. Fails CLOSED: any throw is a redirect, not a render.
  //
  // Super-admin and up, matching /api/v1/admin/sheet-reconcile. This screen
  // enumerates the whole client roster including churn and a client segment
  // most of the company has no reason to see, and names the clients the
  // platform is missing. The page gate is not the security boundary on its own
  // - the route re-checks the same identity on every request, which is this
  // codebase's stated rule in internal-access.ts.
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
        {/* slate-600, not slate-500, and the reason is measured rather than
            preferred: this link sits on the page's bg-[#f6f8fc], where
            slate-500 computes 4.48:1 against WCAG 2.2 AA's 4.5:1 - under the
            bar, not over it. slate-600 is 7.13:1. Same pair, same arithmetic,
            same source as /admin/capacity-people. */}
        <Link
          href="/admin"
          className="inline-flex min-h-[24px] items-center gap-1.5 text-[13px] font-medium text-slate-600 transition-colors hover:text-[#2f66e5]"
        >
          <span aria-hidden="true">&larr;</span> Admin
        </Link>
        <SheetReconcileSection />
      </div>
    </div>
  );
}
