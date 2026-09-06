import { notFound, redirect } from "next/navigation";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { canUseJarvis } from "@/components/capacity/jarvis-access";
import {
  boardMembership,
  loadLateShareSeries,
  loadPerson,
  loadPersonTasks,
} from "@/components/capacity/read";
import AwaitingSweep from "@/components/capacity/AwaitingSweep";
import SchemaFault from "@/components/capacity/SchemaFault";
import PersonView from "@/components/capacity/PersonView";
import { ViewerProvider } from "@/components/capacity/ViewerContext";
import { viewerDisplayName } from "@/components/capacity/viewer-name";

export const dynamic = "force-dynamic";

// /capacity/[person] and /capacity/me. One person's week.
//
// ── NEXT 16.2.6 ────────────────────────────────────────────────────────────
// `params` is a Promise and must be awaited; synchronous access is deprecated
// (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/
// page.md, "Props"). The typed shape is written out rather than taken from the
// global PageProps helper because that helper is generated into .next/types and
// is not resolvable from a bare `npx tsc --noEmit` on a clean tree; the explicit
// form is also what src/app/api/v1/agents/sessions/[id]/messages/route.ts
// already uses in this codebase.
//
// The dynamic-routes guide's requirement to wrap param access in <Suspense>
// applies WITH CACHE COMPONENTS, which next.config.ts does not enable (it sets
// only experimental.turbopackFileSystemCacheForDev). With
// `dynamic = "force-dynamic"` there is no static shell to fill in, so there is
// nothing for a boundary to reveal. The segment's own loading.tsx is the
// page-level fallback the same guide points at, and it already ships.
//
// ── ACCESS, PLAN 8e ────────────────────────────────────────────────────────
//   management                -> that person
//   that person themselves    -> their own week
//   anyone else               -> notFound()
//
// A PERSON YOU MAY NOT SEE RETURNS EXACTLY WHAT A PERSON WHO DOES NOT EXIST
// RETURNS. Not "forbidden", which would confirm they work here. The URL must
// not be usable to enumerate staff, and that property is what most of the shape
// of this file is protecting:
//
//   - There is ONE failure expression, `notFound()`, reached from every refusal.
//     No branch returns a different status, a different page, or a different
//     render time that could be timed apart, because loadPerson does the same
//     two queries either way.
//   - loadPerson is handed the viewer's email and management flag and enforces
//     them IN THE QUERY: for a non-management viewer it filters on her own email
//     rather than on the slug in the URL, so the slug she typed cannot select a
//     row at all. This page could be wrong about who is asking and still not
//     leak, which is the property worth having.
//   - AND loadPerson then checks that the row it got back is the slug that was
//     asked for. Without that, the email filter above quietly turned
//     /capacity/nicole into "render my own week under Nicole's URL" for every
//     account manager. Nothing crossed, but 8e says that URL is notFound(), and
//     a route that renders whatever slug you type has no tested 404 path at all.
//   - The segment is shape-checked before it reaches the database. That is not
//     the security boundary (access.ts is), but /capacity/dustin.svg is a live
//     URL that skips the middleware entirely, per the matcher note in access.ts,
//     and a segment containing a dot never reaches a query here.
//
// "me" is the single exception to the silence, and it leaks nothing: it always
// resolves to whoever is signed in, so telling her that she has no row on the
// board reveals only a fact about herself.
export default async function CapacityPersonPage({
  params,
}: {
  params: Promise<{ person: string }>;
}) {
  const viewer = await resolveCapacityViewer();
  if (!viewer) redirect("/");

  const { person: raw } = await params;

  let segment: string;
  try {
    segment = decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    // Malformed percent-encoding. Indistinguishable from a person who is not
    // here, which is the point.
    notFound();
  }

  // Slug shape or "me". Anything else, including anything carrying a dot, is
  // not a person on this board.
  if (!/^[a-z0-9-]+$/.test(segment)) notFound();

  const read = await loadPerson(segment, viewer.email, viewer.isManagement);

  // A BROKEN READ IS NOT A MISSING PERSON, and conflating them is how the schema
  // collision hid. It has to come before the notFound() branch below, because a
  // 404 for a person who does exist, on a page that is failing to read its own
  // tables, is a lie told in the enumeration defence's own voice.
  //
  // It leaks nothing: this fault is a property of the database, identical for
  // every segment, and it is reached before any lookup that depends on WHO was
  // asked for. In development it is unreachable - read.ts rethrows.
  if (read.status === "degraded") return <SchemaFault fault={read.fault} />;

  const bundle = read.status === "ok" ? read.bundle : null;
  // Scoped to the person the page is about, and only after loadPerson has said
  // this viewer may see her. Fetching it in parallel would mean reading a slug's
  // history before knowing whether the slug is one this viewer is allowed to
  // resolve, which is a small leak in timing and a large one in habit.
  const series = bundle
    ? await loadLateShareSeries(8, bundle.person.slug)
    : { points: [], fault: null };
  // Her whole week of open work, for the work panel's second view. Read here,
  // after loadPerson has cleared the viewer, and handed the book it already
  // returned so the client names on the task rows are the same strings as the
  // rows on the other tab.
  const tasks = bundle
    ? await loadPersonTasks(bundle.person.email, bundle.clients)
    : { tasks: [], fault: null };
  // Whether Jarvis is offered on this page. Decided by the platform's agent
  // access model, about the VIEWER, and it fails closed: no grant, no panel.
  // Asked only once there is a page to put it on.
  const jarvis = bundle ? await canUseJarvis(viewer.email) : false;
  // The name the comment composer prints and stamps on a comment before Asana
  // answers, from the registry by the VIEWER's email (viewer-name.ts). About
  // the reader, not the slug, so it leaks nothing about who was asked for; the
  // fallback is the address, never a guess. Display only: the task-comment
  // route resolves the author from the session and ignores what the page said.
  const viewerName = bundle ? await viewerDisplayName(viewer.email) : viewer.email;

  if (!bundle) {
    if (segment === "me") {
      // Her own URL, and nothing enumerable about it. Management landing here
      // means they carry no client book, which is true of all three of them, so
      // they get the way back to the board they actually use.
      if (viewer.isManagement) {
        return (
          <AwaitingSweep
            role="lead"
            heading="You are not on the capacity board"
            body={
              "This page shows an account manager's own week, and no client book is assigned to " +
              "your login. The team view is what you want."
            }
            backToFleet
          />
        );
      }
      // TWO DIFFERENT TRUTHS, and this used to tell everybody the second one. A
      // person the board covers but has not swept yet is genuinely waiting; a
      // person the board does not cover is not, and telling her "nothing has been
      // swept against your login" is false the moment she has any Asana work at
      // all - which four registered people did when this was measured.
      const membership = await boardMembership(viewer.email);
      return membership === "on-board" ? (
        <AwaitingSweep
          role="am"
          heading="Your own week is coming"
          body={
            "Your clients, your open and overdue work, and where that puts you against a seeded " +
            "estimate of what you can carry. You are on the board and no week has been swept " +
            "against your login yet, so there is nothing to show until the next sweep runs."
          }
        />
      ) : (
        <AwaitingSweep
          role="am"
          heading="You are not on the capacity board"
          body={
            "This board covers the account managers who carry a client book, and your login is " +
            "not one of them. That is a decision about who the board tracks, not a reading of " +
            "your workload - work assigned to you in Asana is not counted here either way. Ask " +
            "an operations lead if you think you should be on it."
          }
        />
      );
    }
    notFound();
  }

  return (
    <ViewerProvider value={{ name: viewerName }}>
      <PersonView
        person={bundle.person}
        clients={bundle.clients}
        others={bundle.others}
        weekStart={bundle.weekStart}
        readAt={bundle.readAt}
        truncated={bundle.truncated}
        registryFault={bundle.registryFault}
        series={series}
        tasks={tasks}
        isManagement={viewer.isManagement}
        viewerEmail={viewer.email}
        jarvis={jarvis}
      />
    </ViewerProvider>
  );
}
