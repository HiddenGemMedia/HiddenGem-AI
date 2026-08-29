/**
 * Does the bound actually hold? Stands up a local server that accepts the
 * connection and then never answers - the exact failure that was hanging the
 * chat, and the one a try/catch does nothing about - and checks that the
 * request gives up on its own.
 */
import { createServer } from "node:http";

const hung = createServer(() => { /* accept, never respond, never close */ });
await new Promise((r) => hung.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${hung.address().port}/document/d/x/export?format=txt`;

console.log("A. the OLD behaviour: fetch with no signal, 6s observation window");
{
  const t0 = Date.now();
  let settled = "still hanging";
  await Promise.race([
    fetch(url, { redirect: "follow" }).then(() => { settled = "resolved"; }).catch((e) => { settled = "rejected: " + e.name; }),
    new Promise((r) => setTimeout(r, 6000)),
  ]);
  console.log(`   after ${Date.now() - t0}ms: ${settled}  <-- this is what held the chat open\n`);
}

console.log("B. the NEW behaviour: same server, AbortSignal.timeout(2000)");
{
  const t0 = Date.now();
  let outcome;
  try {
    await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(2000) });
    outcome = "resolved (unexpected)";
  } catch (e) { outcome = `aborted cleanly as ${e.name}`; }
  const ms = Date.now() - t0;
  console.log(`   after ${ms}ms: ${outcome}`);
  console.log(`   bounded within 2.5s: ${ms < 2500 ? "YES" : "NO"}\n`);
}

console.log("C. the phase budget: 20 hung docs must not exceed the 2500ms ceiling");
{
  const t0 = Date.now();
  const docs = Array.from({ length: 20 }, (_, i) => i);
  const result = await Promise.race([
    Promise.all(docs.map(async () => {
      try { await fetch(url, { signal: AbortSignal.timeout(2000) }); return "x"; } catch { return null; }
    })),
    new Promise((r) => setTimeout(() => r([]), 2500)),
  ]);
  const ms = Date.now() - t0;
  console.log(`   after ${ms}ms: phase returned ${result.length} docs`);
  console.log(`   chat delayed by at most: ${ms}ms  ${ms < 2700 ? "(within budget)" : "(OVER BUDGET)"}`);
}
hung.close();
