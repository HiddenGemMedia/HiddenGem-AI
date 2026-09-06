import { notFound, redirect } from "next/navigation";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { canUseJarvis } from "@/components/capacity/jarvis-access";
import {
  loadClientTasks,
  loadLateShareSeries,
  loadPerson,
  loadPersonTasks,
} from "@/components/capacity/read";
import { clientSlug } from "@/components/capacity/model";
import SchemaFault from "@/components/capacity/SchemaFault";
import PersonView from "@/components/capacity/PersonView";
import ClientTasks from "@/components/capacity/ClientTasks";
import { ViewerProvider } from "@/components/capacity/ViewerContext";
import { viewerDisplayName } from "@/components/capacity/viewer-name";

export const dynamic = "force-dynamic";

// /capacity/[person]/[client]. One client's open work, on one person's book.
//
// ── IT IS THE PERSON PAGE WITH ONE PANE SWAPPED ────────────────────────────
// The approved design's openClient() does not leave the person page: it fills
// the work panel's book pane with the client's bar and task list and leaves the
// identity panel, the rail and the trend where they were. So this route loads
// exactly what ../page.tsx loads - the person, their late-share history and
// their whole week of tasks - and renders the same PersonView with `drill` set,
// which WorkTabs shows in place of the client book. The Tasks pane is still the
// person's whole week. The outline is h1 person, h2 work panel, h3 client.
//
// ── IT ADDS NO ACCESS RULES, AND THAT IS THE DESIGN ────────────────────────
// Every question this route could get wrong about WHO may see WHAT is already
// answered next door in ../page.tsx and in loadPerson, so this route asks
// loadPerson the identical question and then does nothing that could widen the
// answer:
//
//   1. resolveCapacityViewer, same as every /capacity surface.
//   2. loadPerson(person, viewer.email, viewer.isManagement) - which for a
//      non-management viewer filters on HER OWN EMAIL rather than on the slug in
//      the URL, and then re-checks that the row it got back is the slug asked
//      for. Both properties are inherited here for free.
//   3. The client is then looked up IN THE BOOK loadPerson RETURNED. Not by
//      querying capacity_client_weeks for the segment, which is the obvious
//      implementation and the wrong one: it would let /capacity/nicole/<a client
//      of Charlotte's> be answered from a different row than the one the access
//      check covered. If it is not in her returned book, it is notFound().
//   4. Everything else on the page - the trend, the week's tasks, this client's
//      tasks, whether Jarvis is offered - is read AFTER steps 2 and 3, keyed on
//      the email and the client key that came out of the authorised book. None
//      of it takes URL text. None of it runs for a segment that failed.
//
// So there is no query in this file that takes URL text as an argument. The
// segment is only ever COMPARED against clientSlug() of a key that survived
// loadPerson. Getting this route wrong about the viewer would still not leak.
//
// ── ONE FAILURE EXPRESSION ─────────────────────────────────────────────────
// Same rule as the person page: a client you may not see returns exactly what a
// client that does not exist returns. Both refusals are the same notFound(),
// reached before any client-specific read, and the expensive call (loadPerson)
// does the same two queries either way, so the two cannot be timed apart.
//
// "me" is passed straight through to loadPerson, which resolves it to whoever is
// signed in - so /capacity/me/<client> works and reveals nothing but her own
// book, exactly as /capacity/me does.
//
// `params` is a Promise in this Next version and is awaited; see the note in
// ../page.tsx for why the type is written out rather than taken from PageProps.
export default async function CapacityClientPage({
  params,
}: {
  params: Promise<{ person: string; client: string }>;
}) {
  const viewer = await resolveCapacityViewer();
  if (!viewer) redirect("/");

  const { person: rawPerson, client: rawClient } = await params;

  let personSegment: string;
  let clientSegment: string;
  try {
    personSegment = decodeURIComponent(rawPerson).trim().toLowerCase();
    clientSegment = decodeURIComponent(rawClient).trim().toLowerCase();
  } catch {
    // Malformed percent-encoding, indistinguishable from a route that is not here.
    notFound();
  }

  // The same shape gate the person segment gets, applied to both. A segment
  // carrying a dot never reaches a query: /capacity/x/y.svg is a live URL that
  // skips the middleware entirely (see the matcher note in access.ts).
  if (!/^[a-z0-9-]+$/.test(personSegment)) notFound();
  if (!/^[a-z0-9-]+$/.test(clientSegment)) notFound();

  const read = await loadPerson(personSegment, viewer.email, viewer.isManagement);

  // A broken read is not a missing client. Before the notFound() below, for the
  // same reason ../page.tsx puts it there: a 404 from a page that is failing to
  // read its own tables is a lie told in the enumeration defence's voice.
  if (read.status === "degraded") return <SchemaFault fault={read.fault} />;
  if (read.status !== "ok") notFound();

  const bundle = read.bundle;
  const { person, clients } = bundle;

  // THE LOOKUP, and it is a comparison rather than a query. See the header.
  const client = clients.find((c) => clientSlug(c.id) === clientSegment);
  if (!client) notFound();

  // Only now, with an email and a client key that came out of the authorised
  // book rather than out of the URL. The four reads are independent of each
  // other and all sit AFTER the access decision, so they run together; what the
  // person page's note forbids is reading any of this in parallel WITH
  // loadPerson, before the viewer has been cleared for the slug. The two reads
  // shared with the person page are the same calls with the same arguments, so
  // the frame around this client is the frame the reader pressed into it from.
  const [series, tasks, clientTasks, jarvis, viewerName] = await Promise.all([
    loadLateShareSeries(8, person.slug),
    loadPersonTasks(person.email, clients),
    // loadClientTasks documents that it enforces nothing itself.
    loadClientTasks(person.email, client.id),
    canUseJarvis(viewer.email),
    // The comment composer's name for the reader, by the VIEWER's email and
    // never the URL's (viewer-name.ts); the address when the registry cannot
    // name them. Display only: the task-comment route resolves its own author.
    viewerDisplayName(viewer.email),
  ]);

  // ownWeek follows the voice of the page, not the viewer's email: PersonView
  // keys "Your work" and the book's "Your book" on the viewer NOT being
  // management, and the drill sits in that same pane, so it uses the same flag.
  const am = !viewer.isManagement;

  return (
    <ViewerProvider value={{ name: viewerName }}>
      <PersonView
        person={person}
        clients={clients}
        others={bundle.others}
        weekStart={bundle.weekStart}
        readAt={bundle.readAt}
        truncated={bundle.truncated}
        registryFault={bundle.registryFault}
        series={series}
        tasks={tasks}
        isManagement={viewer.isManagement}
        viewerEmail={viewer.email}
        drill={{
          clientName: client.name,
          node: (
            <ClientTasks
              read={clientTasks}
              client={client}
              personName={person.name}
              personSlug={person.slug}
              readAt={bundle.readAt}
              ownWeek={am}
            />
          ),
        }}
        jarvis={jarvis}
      />
    </ViewerProvider>
  );
}
