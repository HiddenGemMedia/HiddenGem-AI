"use client";

import { useState, useEffect, useRef } from "react";
import {
  Gem,
  MessageSquare,
  BookOpen,
  BarChart2,
  Target,
  Settings,
  Mail,
  HelpCircle,
  X,
  Send,
  MessageCircle,
  Bug,
  Check,
  Calculator,
  Building2,
  LogOut,
  Sparkles,
  Shield,
  Activity,
  MoreHorizontal,
  ChevronUp,
  Gauge,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import ClientSwitcher from "./ClientSwitcher";
import type { Client } from "./ChatInterface";

type Props = {
  clients: Client[];
  selectedClient: Client | null;
  onClientChange: (client: Client) => void;
  onSettingsOpen: () => void;
  activeView: "chat" | "knowledge" | "performance" | "email" | "pricing" | "campaigns" | "pms" | "leaderboard" | "tracking";
  onNavigate: (view: "chat" | "knowledge" | "performance" | "email" | "pricing" | "campaigns" | "pms" | "leaderboard" | "tracking") => void;
  hasKnowledgeBase?: boolean;
  hasCampaigns?: boolean;
  hasEmailData?: boolean;
  hasPerformanceData?: boolean;
  hasPricingData?: boolean;
  hasPms?: boolean;
  hasTracking?: boolean;
  onFilterApply?: (month: number, year: number) => void;
  userName?: string | null;
  /** Server-verified access - the links are hidden for everyone else. */
  canAgents?: boolean;
  canAdmin?: boolean;
  /** When false the Chat item stays visible but shows a "Coming soon" pill. */
  canChat?: boolean;
};

const NAV_ITEMS = [
  { icon: MessageSquare, label: "Chat", view: "chat" as const },
  { icon: BookOpen, label: "Knowledge Base", view: "knowledge" as const },
  { icon: BarChart2, label: "Performance", view: "performance" as const },
  { icon: Mail, label: "Email", view: "email" as const },
  { icon: Calculator, label: "Pricing Tool", view: "pricing" as const },
  { icon: Target, label: "Campaigns", view: "campaigns" as const },
  { icon: Building2, label: "PMS Data", view: "pms" as const },
  { icon: Activity, label: "Tracking", view: "tracking" as const },
];

export default function ConversationSidebar({
  clients,
  selectedClient,
  onClientChange,
  onSettingsOpen,
  activeView,
  onNavigate,
  hasKnowledgeBase = false,
  hasCampaigns = false,
  hasEmailData = false,
  hasPerformanceData = false,
  hasPricingData = false,
  hasPms = false,
  hasTracking = false,
  onFilterApply: _onFilterApply,
  userName,
  canAgents = false,
  canAdmin = false,
  canChat = true,
}: Props) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [helpType, setHelpType] = useState<"ticket" | "feedback">("ticket");
  const [helpSubject, setHelpSubject] = useState("");
  const [helpMessage, setHelpMessage] = useState("");
  const [helpSent, setHelpSent] = useState(false);
  const [helpSending, setHelpSending] = useState(false);

  function openHelp(type: "ticket" | "feedback") {
    setHelpType(type);
    setHelpSubject("");
    setHelpMessage("");
    setHelpSent(false);
    setHelpOpen(true);
  }

  function submitHelp() {
    if (!helpMessage.trim()) return;
    setHelpSending(true);
    const subject = encodeURIComponent(
      helpType === "ticket"
        ? `[Support] ${helpSubject || "Help request"}`
        : `[Feedback] ${helpSubject || "Feedback"}`
    );
    const body = encodeURIComponent(helpMessage);
    window.location.href = `mailto:leshan@hiddengem.media?subject=${subject}&body=${body}`;
    setHelpSent(true);
    setHelpSending(false);
    helpCloseTimer.current = setTimeout(() => setHelpOpen(false), 3000);
  }


  return (
    <aside
      className="flex h-full w-[220px] flex-shrink-0 flex-col overflow-y-auto border-r border-[var(--border)] bg-white"
      aria-label="Application navigation"
    >
      {/* Logo section */}
      <div className="px-4 py-4">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-2xl border border-[rgba(193,209,236,1)] bg-[rgba(41,151,255,0.1)]">
            <Gem size={18} className="text-[var(--brand)]" strokeWidth={1.5} />
          </div>
          <div className="flex flex-col">
            <span
              className="text-[14px] font-semibold leading-none tracking-[-0.02em] text-slate-900"
            >
              HiddenGem AI
            </span>
            <span className="mt-1 text-[12px] font-medium text-slate-500">
              Welcome{userName ? ` ${userName}` : ""}
            </span>
          </div>
        </div>
        <div className="mx-0 mb-2 mt-3 border-t border-[var(--border)]" />
      </div>

      {/* Client Switcher section */}
      <div className="px-2 py-1">
        <p className="mb-1 px-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-slate-600">
          Client
        </p>
        <ClientSwitcher
          clients={clients}
          selected={selectedClient}
          onSelect={onClientChange}
        />
        {/* Account contacts — compact side-by-side */}
        {selectedClient && (selectedClient.account_manager || selectedClient.marketing_assistant) && (
          <div className="mt-2 flex items-center gap-1 px-1">
            {selectedClient.account_manager && (
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-[rgba(47,102,229,0.05)] px-2 py-1.5">
                <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[rgba(47,102,229,0.15)] text-[10px] font-bold text-[#2f66e5]">
                  {selectedClient.account_manager[0]}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-semibold text-slate-700">{selectedClient.account_manager}</div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">AM</div>
                </div>
              </div>
            )}
            {selectedClient.marketing_assistant && (
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-[rgba(16,185,129,0.05)] px-2 py-1.5">
                <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[rgba(16,185,129,0.15)] text-[10px] font-bold text-emerald-600">
                  {selectedClient.marketing_assistant[0]}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-semibold text-slate-700">{selectedClient.marketing_assistant}</div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">MA</div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Divider */}
      <div className="mx-4 my-3 border-t border-[var(--border)]" />

      {/* Navigation */}
      <nav className="px-2" aria-label="Main navigation">
        <p className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-600">
          Modules
        </p>
        <div className="space-y-0.5">
          {NAV_ITEMS.filter((item) => {
            if (item.view === "knowledge" && !hasKnowledgeBase) return false;
            if (item.view === "campaigns" && !hasCampaigns) return false;
            if (item.view === "email" && !hasEmailData) return false;
            if (item.view === "performance" && !hasPerformanceData) return false;
            if (item.view === "pricing" && !hasPricingData) return false;
            if (item.view === "pms" && !hasPms) return false;
            if (item.view === "tracking" && !hasTracking) return false;
            return true;
          }).map((item) => {
            const isActive = activeView === item.view;
            // Chat stays visible while access is off, labeled "Coming soon";
            // clicking it shows the coming-soon panel (API routes enforce too).
            const comingSoon = item.view === "chat" && !canChat;
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => onNavigate(item.view)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2",
                  isActive
                    ? "bg-[#2f66e5] text-white shadow-[0_6px_16px_rgba(47,102,229,0.3)]"
                    : "text-slate-500 hover:bg-white/70 hover:text-slate-800"
                )}
              >
                <div className={cn(
                  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors",
                  isActive ? "bg-white/20" : "bg-[rgba(15,23,42,0.06)]"
                )}>
                  <Icon size={13} strokeWidth={isActive ? 2 : 1.75} className={isActive ? "text-white" : "text-current"} />
                </div>
                <span className="text-[12px] font-bold uppercase tracking-[0.07em]">{item.label}</span>
                {comingSoon && (
                  <span className={cn(
                    "ml-auto rounded-full px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-[0.06em]",
                    isActive ? "bg-white/20 text-white" : "bg-[rgba(47,102,229,0.08)] text-[var(--brand)]"
                  )}>
                    Coming soon
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Spacer */}
      <div className="flex-1" />

      {/* More menu */}
      <div className="px-2 mb-2">
        {/* Expanded options — slide up when open */}
        {moreOpen && (
          <div className="mb-1 space-y-0.5 border-t border-[var(--border)] pt-1.5">
            {/* Capacity is UNGATED here on purpose. /capacity does its own access
                work and has three honest answers: management sees the team, an
                account manager is redirected to her own week, and anyone else gets
                a page saying she is not on the board. Hiding the link behind a
                permission the client cannot check would mean fetching capacity
                access on every chat render, and the route already fails closed.
                Until now there was no link to it at all, from anywhere - the board
                shipped reachable only by typing the URL. */}
            <Link href="/capacity" className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                <Gauge size={13} strokeWidth={1.75} />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Capacity</span>
            </Link>
            {canAgents && (
              <a href="/agents" className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all">
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                  <Sparkles size={13} strokeWidth={1.75} />
                </div>
                <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Agents</span>
              </a>
            )}
            {canAdmin && (
              <a href="/admin" className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all">
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                  <Shield size={13} strokeWidth={1.75} />
                </div>
                <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Admin</span>
              </a>
            )}
            <button onClick={() => { openHelp("ticket"); setMoreOpen(false); }} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                <HelpCircle size={13} strokeWidth={1.75} />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Help</span>
            </button>
            <button onClick={() => { onSettingsOpen(); setMoreOpen(false); }} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                <Settings size={13} strokeWidth={1.75} />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Settings</span>
            </button>
            <button
              onClick={async () => {
                const { getSupabaseBrowserClient } = await import("@/lib/supabase/browser");
                await getSupabaseBrowserClient().auth.signOut();
                window.location.reload();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-red-500 transition-all"
            >
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
                <LogOut size={13} strokeWidth={1.75} />
              </div>
              <span className="text-[11px] font-bold uppercase tracking-[0.07em]">Log Out</span>
            </button>
          </div>
        )}

        {/* More toggle button */}
        <button
          onClick={() => setMoreOpen((o) => !o)}
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-white/70 hover:text-slate-800 transition-all"
        >
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[rgba(15,23,42,0.06)]">
            {moreOpen ? <ChevronUp size={13} strokeWidth={1.75} /> : <MoreHorizontal size={13} strokeWidth={1.75} />}
          </div>
          <span className="text-[11px] font-bold uppercase tracking-[0.07em]">More</span>
        </button>
      </div>

      {/* Help modal */}
      {helpOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) setHelpOpen(false); }}>
          <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[2px]" onClick={() => setHelpOpen(false)} />
          <div className="relative bg-white rounded-2xl shadow-[0_24px_64px_rgba(15,23,42,0.18)] w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-[rgba(211,223,244,0.92)]">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[rgba(41,151,255,0.1)]">
                  <HelpCircle size={15} className="text-[var(--brand)]" strokeWidth={2} />
                </div>
                <span className="text-[14px] font-semibold text-slate-900">Get help</span>
              </div>
              <button onClick={() => setHelpOpen(false)} aria-label="Close help" className="text-slate-500 hover:text-slate-600 transition-colors rounded-lg p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2">
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {helpSent ? (
                <div className="flex flex-col items-center gap-3 py-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[rgba(48,209,88,0.12)]">
                    <Check size={22} className="text-[#30d158]" strokeWidth={2} />
                  </div>
                  <div>
                    <p className="text-[14px] font-semibold text-slate-900">Email client opened</p>
                    <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Your email app should open with your message pre-filled. Send it to reach Leshan directly.</p>
                  </div>
                  <button onClick={() => setHelpOpen(false)} className="mt-2 text-[12px] text-[var(--brand)] font-medium hover:underline">
                    Done
                  </button>
                </div>
              ) : (
                <>
                  {/* Type toggle */}
                  <div className="flex gap-2">
                    {([["ticket", Bug, "Support ticket"], ["feedback", MessageCircle, "Feedback"]] as const).map(([type, Icon, label]) => (
                      <button
                        key={type}
                        onClick={() => setHelpType(type)}
                        className={cn(
                          "flex-1 flex items-center justify-center gap-2 py-2 rounded-xl border text-[12px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2",
                          helpType === type
                            ? "bg-[rgba(41,151,255,0.08)] border-[rgba(41,151,255,0.35)] text-[var(--brand)]"
                            : "bg-white border-[rgba(211,223,244,0.92)] text-slate-500 hover:border-[rgba(41,151,255,0.25)] hover:text-slate-700"
                        )}
                      >
                        <Icon size={13} strokeWidth={2} />
                        {label}
                      </button>
                    ))}
                  </div>

                  {/* Subject */}
                  <div>
                    <label className="text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600 block mb-1.5">
                      {helpType === "ticket" ? "What's the issue?" : "Subject"}
                    </label>
                    <input
                      type="text"
                      value={helpSubject}
                      onChange={(e) => setHelpSubject(e.target.value)}
                      placeholder={helpType === "ticket" ? "e.g. Sync not working" : "e.g. Feature idea"}
                      className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 placeholder:text-slate-500 outline-none focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)] transition-all"
                    />
                  </div>

                  {/* Message */}
                  <div>
                    <label className="text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600 block mb-1.5">
                      {helpType === "ticket" ? "Describe the problem" : "Your feedback"}
                    </label>
                    <textarea
                      value={helpMessage}
                      onChange={(e) => setHelpMessage(e.target.value)}
                      placeholder={helpType === "ticket"
                        ? "What were you trying to do? What happened instead?"
                        : "What would make this tool better for you?"}
                      rows={4}
                      className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 placeholder:text-slate-500 outline-none focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)] transition-all resize-none leading-relaxed"
                    />
                  </div>

                  <p className="text-[12px] text-slate-500 leading-relaxed">
                    Sends directly to <span className="font-medium text-slate-600">leshan@hiddengem.media</span> via your email client.
                  </p>

                  <button
                    onClick={submitHelp}
                    disabled={!helpMessage.trim()}
                    className="flex w-full items-center justify-center gap-2 py-2.5 rounded-xl bg-[var(--brand)] hover:bg-[#1579d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2"
                  >
                    {helpSending ? <span className="animate-spin inline-block w-3 h-3 border-2 border-white/40 border-t-white rounded-full" /> : <Send size={13} strokeWidth={2} />}
                    {helpType === "ticket" ? "Send support request" : "Send feedback"}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="border-t border-[var(--border)] px-4 py-3">
        <p className="text-[12px] text-slate-500">
          Powered by HiddenGem Media
        </p>
      </div>
    </aside>
  );
}
