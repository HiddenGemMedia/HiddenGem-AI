"use client";

import { useState, useEffect, useCallback } from "react";
import { ShieldCheck, Check, X, ChevronDown, Mail, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

type Approval = {
  id: string;
  action_type: "send_email";
  payload: { to?: string; subject?: string; body?: string };
  summary: string;
  source: string | null;
  status: "pending" | "approved" | "rejected";
  error: string | null;
  created_at: string;
};

const H = { "X-Dashboard-Session": "1" };

export default function OpsApprovals() {
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const j = await (await fetch("/api/v1/agents/approvals", { headers: H })).json();
      if (Array.isArray(j.approvals)) setApprovals(j.approvals);
    } catch { /* leave as-is */ }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000); // autonomous runs can stage at any time
    window.addEventListener("ops-approvals-refresh", load);
    return () => { clearInterval(t); window.removeEventListener("ops-approvals-refresh", load); };
  }, [load]);

  async function decide(id: string, decision: "approve" | "reject") {
    setBusy(id);
    setFailure(null);
    try {
      const res = await fetch("/api/v1/agents/approvals", {
        method: "POST",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setFailure(j.error ?? "Action failed");
      await load();
    } finally {
      setBusy(null);
    }
  }

  const pending = approvals.filter((a) => a.status === "pending");
  if (pending.length === 0) return null;

  return (
    <section
      className="mb-6 overflow-hidden rounded-[22px] border border-[rgba(255,159,10,0.3)] bg-[rgba(255,159,10,0.05)] shadow-[0_8px_22px_rgba(15,23,42,0.05)]"
      aria-label="Actions awaiting approval"
    >
      <div className="flex items-center gap-2 border-b border-[rgba(255,159,10,0.2)] px-4 py-2.5">
        <ShieldCheck size={15} className="text-[#c98a2e]" strokeWidth={2} />
        <span className="text-[12.5px] font-bold uppercase tracking-[0.08em] text-[#b8740a]">
          Awaiting your approval
        </span>
        <span className="rounded-full bg-[rgba(255,159,10,0.18)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[#b8740a]">
          {pending.length}
        </span>
      </div>

      {failure && (
        <p className="border-b border-[rgba(255,159,10,0.2)] bg-[rgba(220,38,38,0.06)] px-4 py-2 text-[12px] font-medium text-[#dc2626]">
          {failure}
        </p>
      )}

      <div className="divide-y divide-[rgba(255,159,10,0.15)]">
        {pending.map((a) => (
          <div key={a.id} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Mail size={14} className="flex-shrink-0 text-[#c98a2e]" />
              <div className="min-w-0 flex-1 basis-[180px]">
                <p className="truncate text-[13px] font-semibold text-slate-800">{a.summary}</p>
                <p className="mt-0.5 text-[11.5px] text-slate-500">
                  {a.source?.replace("scheduled:", "from ") ?? "Jarvis"} · {new Date(a.created_at).toLocaleString()}
                  {a.error && <span className="ml-1.5 font-medium text-[#dc2626]">last attempt failed: {a.error}</span>}
                </p>
              </div>
              <button
                onClick={() => setExpanded(expanded === a.id ? null : a.id)}
                className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white/70"
                aria-label={expanded === a.id ? "Hide details" : "Show details"}
              >
                <ChevronDown size={14} className={cn("transition-transform", expanded === a.id && "rotate-180")} />
              </button>
              <button
                onClick={() => decide(a.id, "reject")}
                disabled={busy === a.id}
                className="flex h-8 flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border)] bg-white px-2.5 text-[12px] font-semibold text-slate-600 transition hover:border-[rgba(220,38,38,0.4)] hover:text-[#dc2626] disabled:opacity-50"
              >
                <X size={12} strokeWidth={2.5} /> Reject
              </button>
              <button
                onClick={() => decide(a.id, "approve")}
                disabled={busy === a.id}
                className="flex h-8 flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[#1c8a3c] px-2.5 text-[12px] font-semibold text-white transition hover:bg-[#157031] disabled:opacity-50"
              >
                {busy === a.id ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
                Approve & send
              </button>
            </div>

            {expanded === a.id && a.action_type === "send_email" && (
              <div className="mt-3 rounded-xl border border-[var(--border)] bg-white p-3.5 text-[12.5px] leading-relaxed text-slate-700">
                <p><span className="font-semibold text-slate-500">To:</span> {a.payload.to}</p>
                <p className="mt-0.5"><span className="font-semibold text-slate-500">Subject:</span> {a.payload.subject}</p>
                <p className="mt-2 whitespace-pre-wrap border-t border-[var(--border)] pt-2">{a.payload.body}</p>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
