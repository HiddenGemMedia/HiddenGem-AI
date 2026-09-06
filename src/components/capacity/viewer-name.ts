import { isResolved, tryGetPeopleResolver } from "@/lib/capacity/people";

// The name the signed-in person is shown as, and the name their comments carry.
//
// Read from the staff registry (PLAN 7: join people by identity, never by name)
// by EMAIL, which is the one key the session establishes. Used by the three
// /capacity pages to fill ViewerContext and by the task-comment route to build
// the attribution prefix, so what the composer promises and what the route
// posts come from the same lookup.
//
// ── THE FALLBACK IS THE ADDRESS, AND NOTHING ELSE ─────────────────────────
// Not the local part, not a title-cased guess from it, not a name read back
// from Asana. A guessed name written into a client's Asana thread is a wrong
// name recorded permanently, which is the exact failure PLAN 11 refuses to
// ship; the address is at least true, and a reader can act on it. The registry
// being unreadable takes the same fallback for the same reason, and this never
// throws, because a page that cannot name its reader should still render for
// them.
export async function viewerDisplayName(email: string): Promise<string> {
  const fallback = email.trim().toLowerCase();
  try {
    const reg = await tryGetPeopleResolver();
    if (reg.status !== "ok") return fallback;
    const lookup = reg.resolver.byEmail(fallback);
    if (!isResolved(lookup)) return fallback;
    const name = lookup.person.displayName.trim();
    return name || fallback;
  } catch {
    return fallback;
  }
}
