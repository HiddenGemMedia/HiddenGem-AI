import { redirect } from "next/navigation";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { canUseJarvis } from "@/components/capacity/jarvis-access";
import { loadFleet, loadLateShareSeries } from "@/components/capacity/read";
import AwaitingSweep from "@/components/capacity/AwaitingSweep";
import SchemaFault from "@/components/capacity/SchemaFault";
import FleetView from "@/components/capacity/FleetView";
import { ViewerProvider } from "@/components/capacity/ViewerContext";
import { viewerDisplayName } from "@/components/capacity/viewer-name";

export const dynamic = "force-dynamic";

// /capacity. The whole team for management, your own week for everyone else.
//
// ── AUTH ───────────────────────────────────────────────────────────────────
// The gate lives in @/components/capacity/access.ts, which is the block of
// reasoning this file used to carry inline, lifted out unchanged because
// /capacity/[person] and the self-report action now have to make the same
// decision and three copies of a security check drift apart. The short version:
// identity is resolved from the SESSION COOKIE and verified in this process, and
// the middleware's X-User-Email header is required only to AGREE with it. The
// cookie is what an attacker cannot forge; the header is what proves the
// middleware ran at all, which matters because the middleware matcher's asset
// exclusion is not anchored and /capacity/anyone.svg therefore skips it.
// resolveCapacityViewer returns null on every failure, including every thrown
// one, so this page fails CLOSED in each direction.
//
// redirect() throws its own control-flow error, so it stays OUT of every try.
//
// ── ROUTING, PLAN 8e ───────────────────────────────────────────────────────
// This now does what 8e always specified and what the shipped shell carried a
// TODO for: a non-management user is redirected to /capacity/me. The TODO said
// to wait for an email-keyed registry, because /capacity/me could not resolve a
// signed-in email to a person without one, and a redirect into a route that
// cannot identify her produces notFound(), which by 8e is deliberately
// indistinguishable from "you are not allowed to see this".
//
// That is resolved, and not by building the registry: /capacity/me resolves by
// EMAIL against the snapshot rows, which are the only thing that decides who is
// on this board anyway, and it renders the awaiting state rather than
// notFound() when her email has no row. "me" is never enumerable - it is always
// whoever is signed in - so it is the one segment that can safely tell the truth
// about why it is empty.
//
// ── JARVIS ─────────────────────────────────────────────────────────────────
// Whether the assistant is docked in the right-hand column is decided here, by
// canUseJarvis, which answers true only for a viewer with agent access under the
// platform's existing access model. It is a second gate on top of the management
// one above: being allowed to see the board does not by itself mean being
// allowed to ask an agent about it. The answer is passed to the view as a plain
// boolean so FleetView stays free of any access logic of its own.
//
// ── THE VIEWER'S NAME ──────────────────────────────────────────────────────
// Resolved here, on the server, from the staff registry by the session's email
// (viewer-name.ts), and handed down through ViewerProvider so the comment
// composer can say whose name a comment will carry. The fallback is the email
// address, never a guess. It is display only: the task-comment route resolves
// the author from the session on its own and trusts nothing the page passed.
export default async function CapacityPage() {
  const viewer = await resolveCapacityViewer();
  if (!viewer) redirect("/");

  if (!viewer.isManagement) {
    redirect("/capacity/me");
  }

  // Independent lookups, each with its own safe fallback, matching /agents and
  // plan 8e. loadLateShareSeries returning fewer than two points renders no chart
  // rather than an invented one.
  //
  // ── THREE OUTCOMES, NOT TWO ──────────────────────────────────────────────
  // loadFleet used to return `FleetSnapshot | null`, and null meant both "nothing
  // has been swept yet" and "the query failed". That collapse is what made a
  // schema mismatch render as a patient, reassuring empty state for four rounds
  // while the fix was one column rename away. The union is now the thing that
  // stops it: "awaiting" is the honest empty, "degraded" says what broke, and
  // there is no branch that can quietly become the other one.
  //
  // In development "degraded" is unreachable here, because read.ts rethrows a
  // structural fault and error.tsx renders the stack.
  //
  // canUseJarvis fails closed on its own; the catch here is for the case where
  // the lookup itself throws, so that a board which cannot decide whether to
  // show an assistant still shows the board, without one.
  const [fleet, series, jarvis, viewerName] = await Promise.all([
    loadFleet(),
    loadLateShareSeries(),
    canUseJarvis(viewer.email).catch(() => false),
    viewerDisplayName(viewer.email),
  ]);

  if (fleet.status === "degraded") return <SchemaFault fault={fleet.fault} />;

  if (fleet.status === "awaiting") {
    return (
      <AwaitingSweep
        role="lead"
        heading="The team view mounts here"
        body={
          "Every account manager, where each one sits against a seeded ceiling estimate, and who " +
          "has room for the next client. It renders from stored sweep rows rather than from Asana " +
          "directly, so it can always say how old the figures are. Nothing has been swept yet."
        }
      />
    );
  }

  return (
    <ViewerProvider value={{ name: viewerName }}>
      <FleetView snapshot={fleet.snapshot} series={series} jarvis={jarvis} />
    </ViewerProvider>
  );
}
