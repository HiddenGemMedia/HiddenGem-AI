import { notFound, redirect } from "next/navigation";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { loadClientTasks, loadPerson } from "@/components/capacity/read";
import { clientSlug } from "@/components/capacity/model";
import SchemaFault from "@/components/capacity/SchemaFault";
import ClientTasks from "@/components/capacity/ClientTasks";

export const dynamic = "force-dynamic";

// /capacity/[person]/[client]. One client's open work, on one person's book.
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
//
// So there is no query in this file that takes URL text as an argument. The
// segment is only ever COMPARED against clientSlug() of a key that survived
// loadPerson. Getting this route wrong about the viewer would still not leak.
//
// ── ONE FAILURE EXPRESSION ─────────────────────────────────────────────────
// Same rule as the person page: a client you may not see returns exactly what a
// client that does not exist returns. No branch here returns a different status
// or a distinguishable render, and the expensive call (loadPerson) happens
// before any client-specific branch, so the two cannot be timed apart either.
//
// "me" is passed straight through to loadPerson, which resolves it to whoever is
// signed in - so /capacity/me/<client> works and reveals nothing but her own
// book, exactly as /capacity/me does.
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

  const { person, clients, readAt } = read.bundle;

  // THE LOOKUP, and it is a comparison rather than a query. See the header.
  const client = clients.find((c) => clientSlug(c.id) === clientSegment);
  if (!client) notFound();

  // Only now, with a key that came out of her authorised book rather than out of
  // the URL. loadClientTasks documents that it enforces nothing itself.
  const tasks = await loadClientTasks(person.email, client.id);

  return (
    <ClientTasks
      read={tasks}
      clientName={client.name}
      personName={person.name}
      personSlug={person.slug}
      weekStart={read.bundle.weekStart}
      readAt={readAt}
      ownWeek={person.email === viewer.email}
      isManagement={viewer.isManagement}
    />
  );
}
