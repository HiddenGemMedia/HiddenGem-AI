"use client";

import { createContext, useContext, type ReactNode } from "react";

// Who is looking at the page, for the client components that have to say so.
//
// ── WHY A CONTEXT ─────────────────────────────────────────────────────────
// The composer in TaskActivity.tsx prints "Posts to Asana as <b>Nicole, via
// HiddenGem AI</b>" and stamps the same name on the comment it adds to the
// thread before the route answers. The page resolves that name on the server
// from the staff registry (viewer-name.ts), and the composer sits six
// components below the page: PersonView, WorkTabs, TaskBuckets, TaskRow,
// ActivityThread, Composer. Threading it through as a prop would give five
// components an argument none of them reads, and the next person to add a
// component in the middle would have to know to carry it.
//
// ── WHAT IT IS NOT ────────────────────────────────────────────────────────
// Not an identity. Nothing on the server trusts it: the task-comment route
// resolves the author from the SESSION and ignores whatever the browser thinks
// its name is. This is the name to print, and only that.
//
// ── THE DEFAULT ───────────────────────────────────────────────────────────
// "You", for a tree with no provider. scripts/capacity-views-proof.ts renders
// components directly, and a missing provider must produce a sentence rather
// than a throw or the word "undefined". Every route page wraps its view, so on
// a real page the default is never what is on screen.

export type Viewer = { name: string };

const ViewerContext = createContext<Viewer>({ name: "You" });

export function ViewerProvider({ value, children }: { value: Viewer; children: ReactNode }) {
  return <ViewerContext.Provider value={value}>{children}</ViewerContext.Provider>;
}

export function useViewer(): Viewer {
  return useContext(ViewerContext);
}
