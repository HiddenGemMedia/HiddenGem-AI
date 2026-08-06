"use client";

import { useState, useRef, useEffect, useCallback, type ComponentProps } from "react";
import { X, ArrowUp, Volume2, VolumeX, Sparkles } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import VoiceInput, { type VoiceInputHandle } from "./VoiceInput";
import VoiceOutput from "./VoiceOutput";
import VoicePicker from "./VoicePicker";
import { type VoicePersonaId, readSavedPersona, savePersona } from "@/lib/voice-personas";

type Message = { id: string; role: "user" | "assistant"; content: string };

type Props = {
  onClose: () => void;
  initialPrompt?: string;
  /** True when the panel was opened by speaking - voice replies turn on automatically. */
  initialVoice?: boolean;
  onTasksChanged?: () => void;
  onSchedule?: (prompt: string) => void;
  userName?: string | null;
};

const SUGGESTED = [
  "What's overdue and needs attention?",
  "Give me a daily briefing",
  "Help me prioritize this week",
  "Draft a client status update email",
  "What tasks are due today?",
  "Create a campaign launch checklist",
];

// Render markdown links so they open in a new tab (keeps chat state) and are
// brand-colored / underlined for contrast.
const MD_COMPONENTS = {
  a: (props: ComponentProps<"a">) => (
    <a {...props} target="_blank" rel="noopener noreferrer" className="text-[var(--brand)] underline underline-offset-2 hover:opacity-80" />
  ),
};

export default function OpsAriaPanel({ onClose, initialPrompt, initialVoice, onTasksChanged, onSchedule, userName }: Props) {
  const [messages,      setMessages]      = useState<Message[]>([]);
  const [input,         setInput]         = useState("");
  const [streaming,     setStreaming]      = useState<string | null>(null);
  const [isLoading,     setIsLoading]     = useState(false);
  const [sessionId,     setSessionId]     = useState<string | null>(null);
  const [voiceEnabled,  setVoiceEnabled]  = useState(false);
  const [voicePersona,  setVoicePersona]  = useState<VoicePersonaId>("jarvis");
  const [lastResponse,  setLastResponse]  = useState<string | null>(null);

  // Load saved voice preference on mount (client-only)
  useEffect(() => { setVoicePersona(readSavedPersona()); }, []);
  // Spoke to open the panel -> Jarvis speaks back
  useEffect(() => { if (initialVoice) setVoiceEnabled(true); }, [initialVoice]);
  const [activeTool,    setActiveTool]    = useState<string | null>(null);
  const bottomRef   = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const micRef      = useRef<VoiceInputHandle>(null);
  // Conversation mode reads the latest value inside the speech-end callback
  const voiceEnabledRef = useRef(voiceEnabled);
  useEffect(() => { voiceEnabledRef.current = voiceEnabled; }, [voiceEnabled]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  }, [input]);

  const TOOL_LABELS: Record<string, string> = {
    manage_tasks:          "Managing tasks…",
    manage_schedules:      "Managing automations…",
    team_workload:         "Checking team workload…",
    client_health:         "Scanning client health…",
    ghl_conversations:     "Reading client messages…",
    triage_ticket:         "Triaging ticket…",
    check_website:         "Checking website…",
    check_domain:          "Checking domain…",
    check_vendor_status:   "Checking vendor status…",
    check_email_delivery:  "Checking email delivery…",
    asana_browse:          "Browsing Asana…",
    asana_tasks:           "Reading Asana tasks…",
    asana_create_task:     "Creating Asana task…",
    asana_update_task:     "Updating Asana task…",
    asana_comment:         "Commenting in Asana…",
    meeting_actions:       "Pulling meeting notes…",
    list_calendar_events:  "Checking calendar…",
    create_calendar_event: "Creating event…",
    send_email:            "Drafting email…",
    search_emails:         "Searching inbox…",
    search_drive:          "Searching Drive…",
    list_chat_spaces:      "Listing Chat spaces…",
    read_chat_messages:    "Reading Chat messages…",
    send_chat_message:     "Drafting Chat message…",
    save_memory:           "Saving to memory…",
    search_web:            "Searching the web…",
  };

  const handleSend = useCallback(async (msg: string) => {
    const text = msg.trim();
    if (!text || isLoading) return;

    // /schedule [prompt] - hand off to the Scheduled Tasks creator
    if (text.toLowerCase().startsWith("/schedule")) {
      const rest = text.slice("/schedule".length).trim();
      setInput("");
      onSchedule?.(rest);
      return;
    }

    setInput("");
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", content: text }]);
    setIsLoading(true);
    setStreaming("");

    try {
      const res = await fetch("/api/v1/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ message: text, sessionId }),
      });

      if (!res.ok || !res.body) throw new Error("Failed to reach Jarvis");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let full = "";
      let buf  = "";
      let tasksTouched = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const evt = JSON.parse(line.slice(6));
            // Event shape comes straight from runOpsAgentStream:
            // { type:"delta", text }, { type:"tool_start", name }, { type:"done", sessionId }
            if (evt.type === "delta") {
              full += evt.text ?? "";
              setStreaming(full);
              setActiveTool(null); // model is responding again
            } else if (evt.type === "tool_start") {
              setActiveTool(evt.name ?? null);
              if (evt.name === "manage_tasks" || evt.name === "triage_ticket") tasksTouched = true;
            } else if (evt.type === "done") {
              if (evt.sessionId) setSessionId(evt.sessionId);
            } else if (evt.type === "error") {
              throw new Error(evt.message ?? "Jarvis hit an error");
            }
          } catch (parseErr) {
            // Re-throw real errors; ignore partial-line JSON parse failures
            if (parseErr instanceof Error && parseErr.message && !(parseErr instanceof SyntaxError)) throw parseErr;
            continue;
          }
        }
      }

      setLastResponse(full);
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", content: full }]);

      // If Aria created/updated/deleted tasks, refresh the feed behind the panel.
      if (tasksTouched) onTasksChanged?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setMessages((prev) => [...prev, { id: `e-${Date.now()}`, role: "assistant", content: `⚠️ ${msg}` }]);
    } finally {
      setStreaming(null);
      setActiveTool(null);
      setIsLoading(false);
    }
  }, [isLoading, sessionId, onTasksChanged, onSchedule]);

  // Auto-send initialPrompt on mount
  useEffect(() => {
    if (initialPrompt) handleSend(initialPrompt);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close Jarvis"
        className="fixed inset-0 z-40 cursor-default border-0 bg-slate-900/24 backdrop-blur-[2px] animate-fade-in"
        onClick={onClose}
      />

      {/* Panel */}
      <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-white shadow-[0_24px_64px_rgba(15,23,42,0.18)] animate-slide-up sm:max-w-[420px]">
        {/* Brand accent line */}
        <div className="h-[3px] w-full flex-shrink-0 bg-[linear-gradient(90deg,#2f66e5_0%,#bf5af2_100%)]" />
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3" style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,#2f66e5_0%,#bf5af2_100%)] shadow-[0_6px_16px_rgba(47,102,229,0.3)]">
              <Sparkles size={15} className="text-white" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-[14px] font-semibold tracking-[-0.01em] text-slate-900">Jarvis</p>
              <p className="truncate text-[11px] font-medium text-slate-500">Operations AI Assistant</p>
            </div>
          </div>
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <button
              onClick={() => setVoiceEnabled((v) => !v)}
              className={cn(
                "flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold transition-all",
                voiceEnabled
                  ? "bg-[var(--brand)] text-white shadow-sm"
                  : "border border-[var(--border)] text-slate-500 hover:border-[var(--brand)] hover:text-[var(--brand)]"
              )}
              aria-label={voiceEnabled ? "Disable voice" : "Enable voice"}
            >
              {voiceEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />}
              {voiceEnabled ? "Voice on" : "Voice"}
            </button>
            <button
              onClick={onClose}
              className="-m-1.5 rounded-lg p-3 text-slate-400 transition hover:bg-slate-100"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.length === 0 && streaming === null && (
            <div className="space-y-4">
              <div className="rounded-[18px] border border-[var(--border)] bg-[linear-gradient(145deg,rgba(47,102,229,0.06)_0%,rgba(191,90,242,0.05)_100%)] p-4">
                <p className="text-[13px] leading-relaxed text-slate-600">
                  Good day{userName ? `, ${userName}` : ""}. I'm <strong className="font-semibold text-slate-800">Jarvis</strong>, your Operations AI. I can manage tasks, check your calendar, search Gmail, Drive &amp; Chat, draft emails, and more.
                </p>
              </div>
              <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Try asking</p>
              <div className="grid grid-cols-1 gap-2">
                {SUGGESTED.map((s) => (
                  <button
                    key={s}
                    onClick={() => handleSend(s)}
                    className="rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-left text-[12.5px] font-medium text-slate-600 transition-all hover:border-[rgba(47,102,229,0.35)] hover:bg-[rgba(47,102,229,0.03)] hover:text-[var(--brand)]"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <div key={msg.id} className={cn(msg.role === "user" ? "flex justify-end" : "")}>
              {msg.role === "user" ? (
                <div className="max-w-[88%] rounded-2xl bg-[var(--brand)] px-3.5 py-2.5 text-[13px] leading-relaxed text-white">
                  {msg.content}
                </div>
              ) : (
                <div className="prose prose-sm max-w-none text-[13px] text-slate-700 [&_p]:leading-relaxed [&_ul]:mt-1 [&_li]:my-0.5">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{msg.content}</ReactMarkdown>
                </div>
              )}
            </div>
          ))}

          {/* Streaming */}
          {streaming !== null && (
            <div className="prose prose-sm max-w-none text-[13px] text-slate-700">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{streaming || " "}</ReactMarkdown>
            </div>
          )}

          {/* Tool activity */}
          {activeTool && (
            <div className="flex items-center gap-2 text-[12px] text-slate-400">
              <div className="flex gap-0.5">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-slate-300"
                    style={{ animationDelay: `${i * 0.15}s` }}
                  />
                ))}
              </div>
              {TOOL_LABELS[activeTool] ?? "Working…"}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        <VoiceOutput
          text={lastResponse}
          enabled={voiceEnabled}
          persona={voicePersona}
          // Conversation mode: when Jarvis finishes speaking, listen for the reply
          onSpeechEnd={() => { if (voiceEnabledRef.current) micRef.current?.start(); }}
        />

        {/* Input */}
        <div className="border-t border-[var(--border)] p-3" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
          <div className="flex items-end gap-2 rounded-2xl border border-[var(--border)] bg-white px-3 py-2 shadow-[0_2px_12px_rgba(15,23,42,0.05)] transition-all focus-within:border-[rgba(47,102,229,0.4)] focus-within:ring-2 focus-within:ring-[rgba(41,151,255,0.12)]">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(input); }
              }}
              placeholder="Ask Jarvis anything…"
              aria-label="Message Jarvis"
              rows={1}
              disabled={isLoading}
              className="flex-1 resize-none bg-transparent text-[13.5px] text-slate-900 placeholder:text-slate-500 outline-none min-h-[28px] max-h-[120px] disabled:cursor-not-allowed"
            />
            <VoiceInput
              ref={micRef}
              onTranscript={handleSend}
              onInterim={setInput}
              onVoiceStart={() => setVoiceEnabled(true)}
              disabled={isLoading}
              responsive
            />
            <button
              onClick={() => handleSend(input)}
              disabled={!input.trim() || isLoading}
              aria-label="Send message"
              className="relative mb-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-white transition after:absolute after:-inset-2 after:content-[''] hover:opacity-90 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ArrowUp size={13} strokeWidth={2.5} />
            </button>
          </div>
          {voiceEnabled && (
            <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
              <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-slate-500">
                <span className="inline-flex h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--brand)] animate-pulse" />
                <span className="truncate">Conversation mode - Jarvis speaks, then listens. Voice off to stop.</span>
              </p>
              <div className="flex-shrink-0">
                <VoicePicker
                  value={voicePersona}
                  onChange={(id) => { setVoicePersona(id); savePersona(id); }}
                  direction="up"
                />
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
