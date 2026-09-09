// Markdown as Google Chat renders it. Shared, because two places now write into
// a Chat space: the webhook's own reply, and the background worker that
// finishes a slow answer. A heading or a double asterisk that survives into
// Chat is shown literally, so both have to downshift the same way.
//
// NOTE: relative imports only - bundled into Netlify functions.

/** Google Chat renders *bold* (single asterisk) and no headings. */
export function toChatFormat(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*");
}
