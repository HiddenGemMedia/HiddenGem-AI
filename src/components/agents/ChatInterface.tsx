"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import { Send, Volume2, VolumeX, ListTodo, Plus, Loader2, AlertCircle } from "lucide-react";
import MessageBubble, { type Message } from "./MessageBubble";
import ToolActivity from "./ToolActivity";
import TaskPanel from "./TaskPanel";
import VoiceInput from "./VoiceInput";
import VoiceOutput from "./VoiceOutput";

type Session = { id: string; title: string | null; created_at: string };

type Props = {
  googleConnected: boolean;
};

export default function ChatInterface({ googleConnected }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeTools, setActiveTools] = useState<string[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [lastSpoken, setLastSpoken] = useState<string | null>(null);
  const [taskPanelOpen, setTaskPanelOpen] = useState(false);
  const [taskRefresh, setTaskRefresh] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const loadSessions = useCallback(async () => {
    const res = await fetch("/api/v1/agents/sessions", { headers: { "X-Dashboard-Session": "1" } });
    const json = await res.json();
    setSessions(json.sessions ?? []);
  }, []);

  useEffect(() => { loadSessions(); }, [loadSessions]);

  const startNewChat = useCallback(() => {
    setMessages([]);
    setSessionId(null);
    setActiveTools([]);
    setError(null);
    setSidebarOpen(false);
    inputRef.current?.focus();
  }, []);

  const loadSession = useCallback(async (id: string) => {
    const res = await fetch(`/api/v1/agents/sessions`, { headers: { "X-Dashboard-Session": "1" } });
    // Load messages for the selected session
    const msgsRes = await fetch(`/api/v1/agents/sessions/${id}/messages`, { headers: { "X-Dashboard-Session": "1" } }).catch(() => null);
    if (msgsRes?.ok) {
      const json = await msgsRes.json();
      setMessages((json.messages ?? []).map((m: { id: string; role: "user" | "assistant"; content: string }) => ({ id: m.id, role: m.role, content: m.content })));
    }
    setSessionId(id);
    setSidebarOpen(false);
    void res;
  }, []);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || isStreaming) return;
    const msg = text.trim();
    setInput("");
    setError(null);

    const userMsg: Message = { id: crypto.randomUUID(), role: "user", content: msg };
    setMessages((prev) => [...prev, userMsg]);
    setIsStreaming(true);
    setActiveTools([]);

    const assistantId = crypto.randomUUID();
    let fullText = "";

    abortRef.current = new AbortController();

    try {
      const res = await fetch("/api/v1/agents/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ message: msg, sessionId }),
        signal: abortRef.current.signal,
      });

      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      if (!res.body) throw new Error("No response body");

      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "" }]);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const json = line.slice(6).trim();
          if (!json) continue;

          try {
            const event = JSON.parse(json);
            if (event.type === "delta") {
              fullText += event.text;
              setMessages((prev) => prev.map((m) => m.id === assistantId ? { ...m, content: fullText } : m));
              setActiveTools([]);
            } else if (event.type === "tool_start") {
              setActiveTools((prev) => [...prev.filter((t) => t !== event.name), event.name]);
            } else if (event.type === "done") {
              if (!sessionId) setSessionId(event.sessionId);
              setActiveTools([]);
              if (voiceEnabled && fullText) setLastSpoken(fullText);
              loadSessions();
              // Trigger task panel refresh if a task-related tool was used
              setTaskRefresh((n) => n + 1);
            } else if (event.type === "error") {
              setError(event.message);
            }
          } catch { /* malformed line */ }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError(err instanceof Error ? err.message : "Something went wrong");
        setMessages((prev) => prev.filter((m) => m.id !== assistantId));
      }
    } finally {
      setIsStreaming(false);
      setActiveTools([]);
    }
  }, [isStreaming, sessionId, voiceEnabled, loadSessions]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const handleVoiceTranscript = useCallback((text: string) => {
    sendMessage(text);
  }, [sendMessage]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Session sidebar */}
      <aside
        className={`absolute md:relative z-10 top-0 left-0 h-full w-64 bg-white border-r border-[var(--border)] flex flex-col transition-transform duration-200 ${sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"}`}
      >
        <div className="p-3 border-b border-[var(--border)]">
          <button
            onClick={startNewChat}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-[var(--brand)] text-white text-sm font-medium hover:bg-blue-600 transition-colors"
          >
            <Plus size={15} /> New chat
          </button>
        </div>
        <div className="flex-1 overflow-y-auto py-2">
          {sessions.length === 0 ? (
            <p className="text-xs text-[var(--muted-soft)] text-center py-4">No conversations yet</p>
          ) : sessions.map((s) => (
            <button
              key={s.id}
              onClick={() => loadSession(s.id)}
              className={`w-full text-left px-3 py-2 text-sm truncate hover:bg-slate-50 transition-colors ${s.id === sessionId ? "bg-blue-50 text-[var(--brand)]" : "text-[var(--foreground)]"}`}
            >
              {s.title ?? "Untitled"}
            </button>
          ))}
        </div>

        {!googleConnected && (
          <div className="p-3 border-t border-[var(--border)]">
            <a
              href="/api/v1/agents/google"
              className="flex items-center gap-2 text-xs text-[var(--brand)] hover:underline"
            >
              <AlertCircle size={12} /> Connect Google account
            </a>
          </div>
        )}
      </aside>

      {/* Main chat area */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Header */}
        <header className="flex items-center justify-between px-4 py-3 bg-white border-b border-[var(--border)] flex-shrink-0">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen((v) => !v)}
              className="md:hidden text-[var(--muted)] hover:text-[var(--foreground)]"
            >
              ☰
            </button>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[var(--brand)] to-[var(--brand-purple)] flex items-center justify-center shadow-sm">
                <span className="text-white text-xs font-bold">A</span>
              </div>
              <div>
                <p className="text-sm font-semibold text-[var(--foreground)] leading-none">Aria</p>
                <p className="text-[10px] text-[var(--muted-soft)]">Operations Assistant</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setVoiceEnabled((v) => !v)}
              title={voiceEnabled ? "Disable voice" : "Enable voice responses"}
              className={`p-1.5 rounded-lg transition-colors ${voiceEnabled ? "text-[var(--brand)] bg-blue-50" : "text-[var(--muted)] hover:text-[var(--foreground)]"}`}
            >
              {voiceEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
            <button
              onClick={() => setTaskPanelOpen((v) => !v)}
              title="View tasks"
              className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--brand)] transition-colors"
            >
              <ListTodo size={15} />
            </button>
          </div>
        </header>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {messages.length === 0 && (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[var(--brand)] to-[var(--brand-purple)] flex items-center justify-center shadow-md">
                <span className="text-white text-2xl font-bold">A</span>
              </div>
              <div>
                <h2 className="text-lg font-semibold text-[var(--foreground)]">Hi, I&apos;m Aria</h2>
                <p className="text-sm text-[var(--muted)] mt-1 max-w-xs">
                  Your Operations Assistant. I can manage tasks, check your calendar, search emails, and keep the team organised.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center mt-2">
                {[
                  "What tasks are due this week?",
                  "What meetings do I have today?",
                  "Create a task: Review Q2 report",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => sendMessage(prompt)}
                    className="text-xs px-3 py-1.5 rounded-full bg-white border border-[var(--border)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--brand)] transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => <MessageBubble key={msg.id} message={msg} />)}

          {/* Tool activity indicator */}
          {activeTools.length > 0 && (
            <div className="flex justify-start mb-4">
              <div className="flex gap-2.5 max-w-[85%]">
                <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[var(--brand)] to-[var(--brand-purple)] flex-shrink-0 mt-0.5" />
                <div className="bg-white border border-[var(--border)] px-4 py-3 rounded-2xl rounded-bl-sm shadow-sm">
                  <ToolActivity tools={activeTools} />
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 mx-auto w-fit px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-600 text-xs mb-2">
              <AlertCircle size={13} /> {error}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input bar */}
        <div className="px-4 py-3 bg-white border-t border-[var(--border)] flex-shrink-0">
          <div className="flex items-end gap-2 bg-[var(--background)] border border-[var(--border)] rounded-2xl px-3 py-2 focus-within:border-[var(--brand)] transition-colors">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Message Aria…"
              rows={1}
              disabled={isStreaming}
              className="flex-1 resize-none bg-transparent text-sm text-[var(--foreground)] placeholder-[var(--muted-soft)] outline-none min-h-[24px] max-h-32 py-0.5 leading-relaxed"
              style={{ height: "auto" }}
              onInput={(e) => {
                const t = e.currentTarget;
                t.style.height = "auto";
                t.style.height = `${Math.min(t.scrollHeight, 128)}px`;
              }}
            />
            <div className="flex items-center gap-1 flex-shrink-0 pb-0.5">
              <VoiceInput onTranscript={handleVoiceTranscript} disabled={isStreaming} />
              <button
                onClick={() => sendMessage(input)}
                disabled={!input.trim() || isStreaming}
                className="flex items-center justify-center w-8 h-8 rounded-full bg-[var(--brand)] text-white hover:bg-blue-600 disabled:opacity-40 transition-colors"
              >
                {isStreaming ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              </button>
            </div>
          </div>
          <p className="text-[10px] text-[var(--muted-soft)] text-center mt-2">
            Enter to send · Shift+Enter for new line · {voiceEnabled ? "🔊 Voice on" : "Voice off — click 🔊 to enable"}
          </p>
        </div>
      </div>

      {/* Task panel */}
      <TaskPanel open={taskPanelOpen} onClose={() => setTaskPanelOpen(false)} refreshTrigger={taskRefresh} />

      {/* Voice output */}
      <VoiceOutput text={lastSpoken} enabled={voiceEnabled} />
    </div>
  );
}
