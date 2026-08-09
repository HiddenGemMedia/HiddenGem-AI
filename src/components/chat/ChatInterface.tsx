"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { PanelLeft, PanelRight, Gem, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";
import ConversationSidebar from "./ConversationSidebar";
import ConversationHistory from "./ConversationHistory";
import MessageBubble from "./MessageBubble";
import ToolActivityIndicator from "./ToolActivityIndicator";
import ChatInput, { type AttachedFile } from "./ChatInput";
const SettingsModal = dynamic(() => import("@/components/settings/SettingsModal"), { ssr: false, loading: () => null });
const PerformanceDashboardView = dynamic(() => import("@/components/performance/PerformanceDashboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Performance…" /> });
const EmailPerformanceDashboardView = dynamic(() => import("@/components/email/EmailPerformanceDashboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Email Performance…" /> });
const KnowledgeBaseView = dynamic(() => import("@/components/knowledge/KnowledgeBaseView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Knowledge Base…" /> });
const PricingToolView = dynamic(() => import("@/components/pricing/PricingToolView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Pricing Tool…" /> });
const CampaignsDashboardView = dynamic(() => import("@/components/campaigns/CampaignsDashboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Campaigns…" /> });
const PMSDashboardView = dynamic(() => import("@/components/pms/PMSDashboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading PMS Data…" /> });
const LeaderboardView = dynamic(() => import("@/components/leaderboard/LeaderboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Leaderboard…" /> });
const TrackingDashboardView = dynamic(() => import("@/components/tracking/TrackingDashboardView"), { ssr: false, loading: () => <DashboardSkeleton label="Loading Tracking…" /> });
import LoginModal from "@/components/auth/LoginModal";
import VoiceOutput from "@/components/agents/VoiceOutput";
import VoicePicker from "@/components/agents/VoicePicker";
import { type VoiceInputHandle } from "@/components/agents/VoiceInput";
import { type VoicePersonaId, readSavedPersona, savePersona } from "@/lib/voice-personas";

export type Client = {
  id: string;
  name: string;
  slug: string;
  account_manager?: string | null;
  marketing_assistant?: string | null;
  email_sheet_client?: string | null;
  performance_sheet_gid?: string | null;
};

export type Conversation = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
};

export type MessageAttachment = {
  name: string;
  mediaType: string;
  preview?: string; // object URL - display only, not persisted
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  isError?: boolean;
  retryContent?: string;
  attachments?: MessageAttachment[];
};

type WorkspaceView = "chat" | "knowledge" | "performance" | "email" | "pricing" | "campaigns" | "pms" | "leaderboard" | "tracking";

type Props = {
  initialClients: Client[];
  isAuthenticated: boolean;
  authError?: string | null;
  userId?: string | null;
  userName?: string | null;
  /** Computed server-side from the same checks that gate the pages - links hidden otherwise. */
  canAgents?: boolean;
  canAdmin?: boolean;
  /** Admin-managed chat allowlist. When false, every other module still works -
   * the Chat tab just renders as "Coming soon" (API routes also enforce it). */
  canChat?: boolean;
  /** Internal-only dashboards - fixed per-dashboard allowlists in
   * lib/internal-access.ts; hidden for everyone else (API routes enforce too). */
  canLeaderboard?: boolean;
  canTracking?: boolean;
};

const STORAGE_KEY_CLIENT = "hgm_selected_client_id";
const STORAGE_KEY_VIEW   = "hgm_active_view";
function readStorage(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

export default function ChatInterface({ initialClients, isAuthenticated, authError, userId, userName, canAgents, canAdmin, canChat = true, canLeaderboard = false, canTracking = false }: Props) {
  const [clients, setClients] = useState<Client[]>(initialClients);
  const [selectedClient, setSelectedClient] = useState<Client | null>(() => {
    const saved = readStorage(STORAGE_KEY_CLIENT);
    const fromStorage = saved ? initialClients.find((c) => c.id === saved) : null;
    const defaultClient = initialClients.find((c) => c.name === "Paradise Pointe") ?? initialClients[0] ?? null;
    return fromStorage ?? defaultClient;
  });
  const [selectedConversationId, setSelectedConversationId] = useState<
    string | null
  >(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingMessage, setStreamingMessage] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // Honest progress while Jarvis works: elapsed seconds + how many data
  // sources it has consulted, so long answers explain themselves in the UI.
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sourcesUsed, setSourcesUsed] = useState(0);
  const [leftNavOpen, setLeftNavOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const initialHistorySet = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeView, setActiveView] = useState<WorkspaceView>(() => {
    const stored = (readStorage(STORAGE_KEY_VIEW) as WorkspaceView | null) ?? "chat";
    // A stale stored view must not resurrect an internal-only dashboard for
    // someone who lost (or never had) access to it.
    if (!canLeaderboard && stored === "leaderboard") return "chat";
    if (!canTracking && stored === "tracking") return "chat";
    return stored;
  });
  const [hasKnowledgeBase, setHasKnowledgeBase] = useState(false);
  const [hasCampaigns, setHasCampaigns] = useState(false);
  const [hasEmailData, setHasEmailData] = useState(false);
  const [hasPerformanceData, setHasPerformanceData] = useState(false);
  const [hasPricingData, setHasPricingData] = useState(false);
  const [hasPms, setHasPms] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);
  // Fresh page = fresh scroll position - switching modules must not inherit
  // the previous module's scroll offset.
  useEffect(() => { mainScrollRef.current?.scrollTo({ top: 0 }); }, [activeView]);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(false);
  const [lastAssistantMessage, setLastAssistantMessage] = useState<string | null>(null);
  const [voicePersona, setVoicePersona] = useState<VoicePersonaId>("jarvis");
  const micRef = useRef<VoiceInputHandle>(null);
  // Conversation mode reads the live value inside the speech-end callback
  const voiceEnabledRef = useRef(voiceOutputEnabled);
  useEffect(() => { voiceEnabledRef.current = voiceOutputEnabled; }, [voiceOutputEnabled]);
  useEffect(() => { setVoicePersona(readSavedPersona()); }, []);

  const refreshClients = useCallback(() => {
    fetch("/api/v1/clients", { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j.clients)) {
          setClients(j.clients);
          // If the currently selected client was deactivated, clear the selection
          setSelectedClient((prev) => {
            if (!prev) return j.clients.find((c: Client) => c.name === "Paradise Pointe") ?? j.clients[0] ?? null;
            return j.clients.find((c: Client) => c.id === prev.id) ?? j.clients[0] ?? null;
          });
        }
      })
      .catch(() => {});
  }, []);

  // The server provides the full client list (same fields as /api/v1/clients),
  // so only fall back to the API when the server-side fetch failed or was empty.
  // refreshClients stays wired to SettingsModal so edits still refresh the list.
  useEffect(() => {
    if (initialClients.length === 0) refreshClients();
  }, [initialClients, refreshClients]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const mqMd = window.matchMedia("(max-width: 1023px)");
    const update = () => {
      if (mq.matches) {
        setLeftNavOpen(false);
        setHistoryOpen(false);
      } else if (mqMd.matches) {
        setHistoryOpen(false);
      }
    };
    update();
    mq.addEventListener("change", update);
    mqMd.addEventListener("change", update);
    return () => {
      mq.removeEventListener("change", update);
      mqMd.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingMessage]);

  // Fetch conversations whenever the selected client changes.
  // Skipped when chat access is off - the route would 403 anyway.
  useEffect(() => {
    if (!selectedClient || !canChat) { setConversations([]); return; }
    const convUrl = userId
      ? `/api/v1/clients/${selectedClient.id}/conversations?user_id=${userId}`
      : `/api/v1/clients/${selectedClient.id}/conversations`;
    fetch(convUrl, {
      headers: { "X-Dashboard-Session": "1" },
    })
      .then((r) => r.json())
      .then((j) => {
        const convs: Conversation[] = j.conversations ?? [];
        setConversations(convs);
        if (!initialHistorySet.current) {
          initialHistorySet.current = true;
          if (convs.length > 0) setHistoryOpen(true);
        }
      })
      .catch(() => setConversations([]));
  }, [selectedClient?.id, canChat]);

  // Check if the selected client has any knowledge base documents.
  // Probe failures (non-OK or network) are "unknown", not "no data": keep the
  // last known gate so a transient error doesn't hide tabs or eject the user.
  useEffect(() => {
    if (!selectedClient) { setHasKnowledgeBase(false); return; }
    fetch(`/api/v1/clients/${selectedClient.id}/knowledge`, {
      headers: { "X-Dashboard-Session": "1" },
    })
      .then(async (r) => {
        if (!r.ok) return;
        const j = await r.json();
        const hasKB = Array.isArray(j.docs) && j.docs.length > 0;
        setHasKnowledgeBase(hasKB);
        if (!hasKB) setActiveView((v) => v === "knowledge" ? "chat" : v);
      })
      .catch(() => {});
  }, [selectedClient?.id]);

  // Check if the selected client has a Meta Ads account assigned
  useEffect(() => {
    if (!selectedClient) { setHasCampaigns(false); return; }
    fetch(`/api/v1/clients/${selectedClient.id}/campaigns`, {
      headers: { "X-Dashboard-Session": "1" },
    })
      .then(async (r) => {
        if (!r.ok) return;
        const j = await r.json();
        // Show the campaigns tab for any client with a Meta assignment OR real
        // ads_roi data - the view renders ROI data even without an ad account.
        const has = j.assignment != null || Object.keys(j.adsRoi || {}).length > 0;
        setHasCampaigns(has);
        if (!has) setActiveView((v) => v === "campaigns" ? "chat" : v);
      })
      .catch(() => {});
  }, [selectedClient?.id]);

  useEffect(() => {
    if (!selectedClient) { setHasEmailData(false); setHasPerformanceData(false); setHasPricingData(false); setHasPms(false); return; }
    const id = selectedClient.id;
    fetch(`/api/v1/email-performance?tenant_id=${id}`, { headers: { "X-Dashboard-Session": "1" } })
      .then(async (r) => {
        if (!r.ok) return;
        const j = await r.json();
        const has = Array.isArray(j.rows) && j.rows.length > 0;
        setHasEmailData(has);
        if (!has) setActiveView((v) => v === "email" ? "chat" : v);
      }).catch(() => {});
    fetch(`/api/v1/clients/${id}/performance-data`, { headers: { "X-Dashboard-Session": "1" } })
      .then(async (r) => {
        if (!r.ok) return;
        const j = await r.json();
        const has = Array.isArray(j.rows) && j.rows.some((row: Record<string, unknown>) =>
          row.total_booking_revenue != null || row.new_leads != null || row.ttl_followers != null);
        setHasPerformanceData(has);
        if (!has) setActiveView((v) => v === "performance" ? "chat" : v);
      }).catch(() => {});
    fetch(`/api/v1/clients/${id}/pricing`, { headers: { "X-Dashboard-Session": "1" } })
      .then(async (r) => {
        if (!r.ok) return;
        const j = await r.json();
        const has = Array.isArray(j.properties) && j.properties.length > 0;
        setHasPricingData(has);
        setHasPms(has); // PMS tab shows when properties exist
        if (!has) setActiveView((v) => (v === "pricing" || v === "pms") ? "chat" : v);
      }).catch(() => {});
  }, [selectedClient?.id]);

  // Tracking exists only for flohom: switching clients while on it left the
  // view stuck - chat content rendered via fall-through but the input bar
  // (gated on activeView === "chat") never did. Snap back like the other views.
  const trackingAvailable = selectedClient?.slug === "flohom" && canTracking;
  useEffect(() => {
    if (!trackingAvailable) setActiveView((v) => (v === "tracking" ? "chat" : v));
  }, [trackingAvailable]);

  const handleNewConversation = useCallback(() => {
    setSelectedConversationId(null);
    setMessages([]);
    setStreamingMessage(null);
    setActiveTool(null);
  }, []);

  const handleDeleteConversation = useCallback(
    async (conversationId: string) => {
      if (!selectedClient) return;
      if (!confirm("Delete this conversation? This can't be undone.")) return;

      // Optimistically remove from the list
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      // If the open conversation was deleted, reset to a fresh chat
      if (selectedConversationId === conversationId) {
        setSelectedConversationId(null);
        setMessages([]);
        setStreamingMessage(null);
        setActiveTool(null);
      }

      try {
        const res = await fetch(
          `/api/v1/conversations/${conversationId}?tenant_id=${selectedClient.id}`,
          { method: "DELETE", headers: { "X-Dashboard-Session": "1" } }
        );
        if (!res.ok) throw new Error("delete failed");
      } catch {
        // Roll back by refetching the list
        const convUrl = userId
          ? `/api/v1/clients/${selectedClient.id}/conversations?user_id=${userId}`
          : `/api/v1/clients/${selectedClient.id}/conversations`;
        fetch(convUrl, { headers: { "X-Dashboard-Session": "1" } })
          .then((r) => r.json())
          .then((j) => setConversations(j.conversations ?? []))
          .catch(() => {});
        alert("Couldn't delete the conversation. Please try again.");
      }
    },
    [selectedClient, selectedConversationId, userId]
  );

  const fetchMessages = useCallback(
    async (conversationId: string) => {
      if (!selectedClient) return;
      setIsLoading(true);
      try {
        const res = await fetch(
          `/api/v1/conversations/${conversationId}/messages?tenant_id=${selectedClient.id}`,
          { headers: { "X-Dashboard-Session": "1" } }
        );
        if (!res.ok) return;
        const json = await res.json();
        setMessages(
          (json.data ?? []).map((m: { id: string; role: "user" | "assistant"; content: string; created_at: string }) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            created_at: m.created_at,
          }))
        );
      } catch {
        // silently ignore - user can still type
      } finally {
        setIsLoading(false);
      }
    },
    [selectedClient]
  );

  useEffect(() => {
    if (!selectedConversationId) return;
    setMessages([]);
    setStreamingMessage(null);
    fetchMessages(selectedConversationId);
  }, [selectedConversationId, fetchMessages]);

  const handleClientChange = useCallback(
    (client: Client) => {
      setSelectedClient(client);
      writeStorage(STORAGE_KEY_CLIENT, client.id);
      handleNewConversation();
    },
    [handleNewConversation]
  );

  const handleSend = useCallback(
    async (content: string, attachedFiles: AttachedFile[] = []) => {
      if (!selectedClient || (!content.trim() && attachedFiles.length === 0) || isLoading) return;

      // Convert files to base64 for the API
      const apiAttachments = await Promise.all(
        attachedFiles.map(async ({ file, preview }) => {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve((reader.result as string).split(",")[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          return { name: file.name, mediaType: file.type, data: base64, preview };
        })
      );

      const userMsg: Message = {
        id: `user-${Date.now()}`,
        role: "user",
        content,
        created_at: new Date().toISOString(),
        attachments: apiAttachments.map(({ name, mediaType, preview }) => ({ name, mediaType, preview })),
      };
      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);
      setStreamingMessage("");
      setElapsedSec(0);
      setSourcesUsed(0);
      const startedAt = Date.now();
      const elapsedTimer = setInterval(() => setElapsedSec(Math.round((Date.now() - startedAt) / 1000)), 1000);

      const TOOL_LABELS: Record<string, string> = {
        search_knowledge_base: "Searching knowledge base...",
        query_pms_data: "Looking up bookings...",
        query_meta_ads: "Fetching Meta Ads data...",
        get_performance_metrics: "Calculating performance metrics...",
        get_audience_assets: "Loading audience assets...",
        get_pricing_data: "Analyzing occupancy and pricing...",
        get_revenue_intelligence: "Reading revenue intelligence...",
        get_campaign_roi: "Calculating campaign ROI...",
        get_email_performance: "Fetching email performance...",
        query_ghl_contacts: "Looking up CRM contacts...",
        read_brain: "Consulting the brain...",
        save_memory: "Saving a note...",
        search_web: "Searching the web...",
      };

      // The user message persists before streaming starts and finished replies
      // persist even if the connection dies, so a dropped stream is recoverable.
      const pollForReply = async (convId: string, attempts: number, intervalMs: number) => {
        for (let attempt = 0; attempt < attempts; attempt++) {
          try {
            const r = await fetch(
              `/api/v1/conversations/${convId}/messages?tenant_id=${selectedClient.id}`,
              { headers: { "X-Dashboard-Session": "1" } }
            );
            if (r.ok) {
              const j = await r.json();
              const list = (j.data ?? []) as Array<{ id: string; role: "user" | "assistant"; content: string; created_at: string }>;
              if (list.length > 0 && list[list.length - 1].role === "assistant") return list;
            }
          } catch { /* keep polling */ }
          await new Promise((res) => setTimeout(res, intervalMs));
        }
        return null;
      };

      // Two-stage recovery. Stage 1: brief poll in case the original run
      // survived the dropped connection. Stage 2: the edge runtime kills long
      // multi-tool runs entirely - hand the conversation to the background
      // runner (15 min budget) and wait patiently for the finished reply.
      const recoverPersistedReply = async (convId: string | null | undefined) => {
        if (!convId || !selectedClient) return null;
        setActiveTool("Reconnecting...");
        const quick = await pollForReply(convId, 3, 3000);
        if (quick) return quick;
        try {
          const kick = await fetch("/api/v1/chat/continue", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
            body: JSON.stringify({ tenant_id: selectedClient.id, conversation_id: convId }),
          });
          if (!kick.ok && kick.status !== 202) return null;
        } catch {
          return null;
        }
        setActiveTool("Jarvis is still working on your answer...");
        return pollForReply(convId, 45, 5000); // up to ~4 minutes
      };

      try {
        const res = await fetch("/api/v1/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Dashboard-Session": "1",
          },
          body: JSON.stringify({
            message: content,
            conversation_id: selectedConversationId,
            tenant_id: selectedClient.id,
            user_id: userId ?? undefined,
            stream: true,
            attachments: apiAttachments.map(({ name, mediaType, data }) => ({ name, mediaType, data })),
          }),
        });

        if (!res.ok || !res.body) {
          let msg = `Request failed (${res.status})`;
          try {
            const body = await res.json();
            if (body?.error?.message) msg = body.error.message;
          } catch { /* ignore */ }
          throw new Error(msg);
        }

        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buffer = "";
        let fullContent = "";
        let newConversationId = selectedConversationId;
        let gotDone = false;

        // Watchdog: server heartbeats arrive every 10s, so 45s of total
        // silence means the stream is dead - without this, reader.read()
        // blocks forever and the UI spins indefinitely.
        const IDLE_MS = 45000;
        const readWithWatchdog = async () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const idle = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("STREAM_IDLE")), IDLE_MS);
          });
          try {
            return await Promise.race([reader.read(), idle]);
          } finally {
            clearTimeout(timer);
          }
        };

        const applyRecovered = (list: Array<{ id: string; role: "user" | "assistant"; content: string; created_at: string }>, convId: string) => {
          setMessages(list.map((m) => ({ id: m.id, role: m.role, content: m.content, created_at: m.created_at })));
          setLastAssistantMessage(list[list.length - 1].content);
          if (!selectedConversationId) setSelectedConversationId(convId);
        };

        try {
          while (true) {
            const { done, value } = await readWithWatchdog();
            if (done) break;
            buffer += dec.decode(value, { stream: true });

            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              if (!line.startsWith("data: ")) continue;
              try {
                const evt = JSON.parse(line.slice(6));
                if (evt.type === "start") {
                  newConversationId = evt.conversation_id;
                } else if (evt.type === "tool_start") {
                  setActiveTool(TOOL_LABELS[evt.name] ?? `Using ${evt.name}...`);
                  setSourcesUsed((n) => n + 1);
                } else if (evt.type === "delta") {
                  setActiveTool(null);
                  fullContent += evt.text;
                  setStreamingMessage(fullContent);
                } else if (evt.type === "done") {
                  gotDone = true;
                  newConversationId = evt.conversation_id;
                } else if (evt.type === "error") {
                  throw new Error(evt.message ?? "Unknown error from server");
                }
              } catch (parseErr) {
                // Re-throw real errors; swallow JSON parse failures on partial lines
                if (parseErr instanceof SyntaxError) continue;
                throw parseErr;
              }
            }
          }
        } catch (streamErr) {
          // The transport died mid-reply. The server keeps generating and
          // persists the answer, so try to recover it before surfacing an error.
          reader.cancel().catch(() => {});
          setActiveTool(null);
          setStreamingMessage(null);
          const recovered = await recoverPersistedReply(newConversationId);
          if (recovered && newConversationId) {
            applyRecovered(recovered, newConversationId);
            return;
          }
          if (streamErr instanceof Error && streamErr.message === "STREAM_IDLE") {
            throw new Error("The connection stalled and the reply could not be recovered. Please try again.");
          }
          throw streamErr;
        }

        // Stream closed cleanly but without a done event (edge cut us off at
        // the end) - the persisted copy is authoritative if we can get it.
        if (!gotDone) {
          const recovered = await recoverPersistedReply(newConversationId);
          if (recovered && newConversationId) {
            applyRecovered(recovered, newConversationId);
            return;
          }
          if (!fullContent) {
            throw new Error("The connection dropped before the reply arrived. Please try again.");
          }
          // fall through: render the partial content we did receive
        }

        setLastAssistantMessage(fullContent);
        setMessages((prev) => [
          ...prev,
          {
            id: `asst-${Date.now()}`,
            role: "assistant",
            content: fullContent,
            created_at: new Date().toISOString(),
          },
        ]);
        if (newConversationId && !selectedConversationId) {
          setSelectedConversationId(newConversationId);
        }
      } catch (err) {
        console.error("[chat]", err);
        const msg = err instanceof Error ? err.message : "Something went wrong. Please try again.";
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "assistant",
            content: `⚠️ ${msg}`,
            created_at: new Date().toISOString(),
            isError: true,
            retryContent: content,
          },
        ]);
      } finally {
        clearInterval(elapsedTimer);
        setStreamingMessage(null);
        setActiveTool(null);
        setIsLoading(false);
      }
    },
    [selectedClient, isLoading, selectedConversationId]
  );

  const handleRetry = useCallback(
    (retryContent: string) => {
      setMessages((prev) => {
        // Remove the trailing error message and the user message before it
        const withoutError = prev.length > 0 && prev[prev.length - 1].isError
          ? prev.slice(0, -1)
          : prev;
        const m = withoutError.length;
        return m > 0 && withoutError[m - 1].role === "user"
          ? withoutError.slice(0, -1)
          : withoutError;
      });
      handleSend(retryContent);
    },
    [handleSend]
  );

  const currentTitle = selectedConversationId
    ? (conversations.find((c) => c.id === selectedConversationId)?.title ??
      "Conversation")
    : "New conversation";

  // Render from a normalized view so a stale state value can never desync
  // the content from its chrome (input bar, title) - not even for one frame.
  const view = activeView === "tracking" && !trackingAvailable ? "chat" : activeView;

  const headerTitle =
    view === "performance" ? "Performance" :
    view === "email" ? "Email Performance" :
    view === "knowledge" ? "Knowledge Base" :
    view === "pricing" ? "Pricing Tool" :
    view === "campaigns" ? "Campaigns" :
    view === "pms" ? "PMS Data" :
    view === "tracking" ? "Tracking" :
    currentTitle;
  const showHistory = view === "chat" && canChat;

  return (
    <div
      className="relative flex h-screen-safe overflow-hidden bg-[#eef4fd] text-slate-900"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
      >
        <div className="absolute -right-24 top-[-12rem] h-[30rem] w-[30rem] rounded-full bg-[rgba(41,151,255,0.12)] blur-3xl" />
        <div className="absolute left-1/2 top-1/3 h-[22rem] w-[22rem] -translate-x-1/2 rounded-full bg-[rgba(255,159,10,0.08)] blur-3xl" />
      </div>

      {/* Mobile overlay backdrop - left */}
      {leftNavOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-20 w-full cursor-default border-0 bg-slate-900/24 backdrop-blur-[2px] md:hidden"
          onClick={() => setLeftNavOpen(false)}
        />
      )}

      {/* Column 1: Left Nav */}
      <div
        aria-hidden={!leftNavOpen}
        className={cn(
          "flex-shrink-0 transition-[width] duration-200 ease-in-out overflow-hidden",
          "md:relative fixed inset-y-0 left-0 z-30",
          leftNavOpen ? "w-[220px]" : "w-0"
        )}
      >
        <ConversationSidebar
          clients={clients}
          selectedClient={selectedClient}
          onClientChange={handleClientChange}
          onSettingsOpen={() => setSettingsOpen(true)}
          activeView={activeView}
          onNavigate={(view) => {
            setActiveView(view);
            writeStorage(STORAGE_KEY_VIEW, view);
            // On phones the nav is an overlay drawer - slide it away so the
            // newly selected page is immediately visible.
            if (window.matchMedia("(max-width: 767px)").matches) setLeftNavOpen(false);
          }}
          hasKnowledgeBase={hasKnowledgeBase}
          hasCampaigns={hasCampaigns}
          hasEmailData={hasEmailData}
          hasPerformanceData={hasPerformanceData}
          hasPricingData={hasPricingData}
          hasPms={hasPms}
          hasTracking={selectedClient?.slug === "flohom" && canTracking}
          onFilterApply={(_month, _year) => { /* filter wired */ }}
          userName={userName}
          canAgents={canAgents}
          canAdmin={canAdmin}
          canChat={canChat}
        />
      </div>

      {/* Column 2: Chat Center */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col bg-white/60">
        {/* Header */}
        <header className="flex flex-shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[rgba(255,255,255,0.68)] px-4 backdrop-blur-xl" style={{ minHeight: "3.5rem", paddingTop: "max(0px, env(safe-area-inset-top))" }}>
          {/* Toggle left nav */}
          <button
            onClick={() => setLeftNavOpen((v) => !v)}
            className="flex-shrink-0 rounded-xl border border-transparent p-3 sm:p-2.5 text-slate-500 transition-colors hover:border-[var(--border)] hover:bg-white/70 hover:text-[var(--brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
            aria-label="Toggle navigation"
          >
          <PanelLeft size={15} />
          </button>

          {/* Breadcrumb */}
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-[12px]">
            {selectedClient && (
              <>
                <span className="truncate text-slate-600">
                  {selectedClient.name}
                </span>
                <span className="select-none text-slate-500">/</span>
              </>
            )}
            <span className="truncate font-medium text-slate-900">{headerTitle}</span>
          </nav>


          {/* Leaderboard button - internal-only (lib/internal-access.ts) */}
          {canLeaderboard && (
            <button
              onClick={() => {
                const next = activeView === "leaderboard" ? "chat" : "leaderboard"
                setActiveView(next)
                if (next === "leaderboard") setLeftNavOpen(false)
                else setLeftNavOpen(true)
              }}
              className="flex-shrink-0 rounded-xl px-3 py-1.5 text-[12px] font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
              style={{ background: activeView === "leaderboard" ? '#005bbf' : '#0071E3' }}
              aria-label="Leaderboard"
            >
              Leaderboard
            </button>
          )}

          {/* Toggle right history panel */}
          <button
            onClick={() => setHistoryOpen((v) => !v)}
            disabled={!showHistory}
            className="flex-shrink-0 rounded-xl border border-transparent p-3 sm:p-2.5 text-slate-500 transition-colors hover:border-[var(--border)] hover:bg-white/70 hover:text-[var(--brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
            aria-label="Toggle conversation history"
          >
            <PanelRight size={15} />
          </button>

        </header>

        {/* Messages */}
        <div ref={mainScrollRef} className="flex-1 overflow-y-auto bg-transparent">
          {view === "leaderboard" && canLeaderboard ? (
            <LeaderboardView />
          ) : view === "performance" ? (
            <PerformanceDashboardView clientName={selectedClient?.name ?? "Client"} clientId={selectedClient?.id ?? ""} />
          ) : view === "email" ? (
            <EmailPerformanceDashboardView clientName={selectedClient?.name ?? ""} clientId={selectedClient?.id} emailSheetClient={selectedClient?.email_sheet_client} />
          ) : view === "knowledge" && selectedClient ? (
            <KnowledgeBaseView clientId={selectedClient.id} clientName={selectedClient.name} onDocsChange={(count) => setHasKnowledgeBase(count > 0)} />
          ) : view === "pricing" && selectedClient ? (
            <PricingToolView clientId={selectedClient.id} clientName={selectedClient.name} />
          ) : view === "campaigns" && selectedClient ? (
            <CampaignsDashboardView clientId={selectedClient.id} clientName={selectedClient.name} clientSlug={selectedClient.slug} />
          ) : view === "pms" ? (
            <PMSDashboardView clientId={selectedClient?.id} clientName={selectedClient?.name} />
          ) : view === "tracking" && trackingAvailable ? (
            <TrackingDashboardView clientId={selectedClient?.id} />
          ) : !canChat ? (
            <ChatComingSoon />
          ) : messages.length === 0 && streamingMessage === null && !isLoading ? (
            <EmptyState clientName={selectedClient?.name} onSuggestion={handleSend} />
          ) : (
            <div className="mx-auto max-w-3xl space-y-1 px-3 sm:px-6 py-8">
              {messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  onRetry={msg.isError ? handleRetry : undefined}
                />
              ))}
              {streamingMessage !== null && (
                <MessageBubble
                  message={{
                    id: "streaming",
                    role: "assistant",
                    content: streamingMessage,
                    created_at: new Date().toISOString(),
                  }}
                  isStreaming
                />
              )}
              {activeTool && (
                <div className="flex flex-col items-start gap-1.5 py-2">
                  <ToolActivityIndicator activity={activeTool} />
                  {elapsedSec >= 15 && (
                    <p className="pl-1 text-[12px] text-slate-500">
                      {sourcesUsed > 0 ? `${sourcesUsed} data source${sourcesUsed === 1 ? "" : "s"} consulted · ` : ""}
                      {elapsedSec}s elapsed
                      {elapsedSec >= 25 &&
                        (activeTool.includes("still working")
                          ? " · heavy analysis runs 2-4 minutes total - your answer will arrive"
                          : " · cross-source analysis like this usually takes 1-3 minutes")}
                    </p>
                  )}
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Input - hidden entirely while chat access is off (Coming soon) */}
        {view === "chat" && canChat ? (
          <div className="mx-auto w-full max-w-3xl border-t border-[var(--border)] px-4 pt-4" style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}>
            {voiceOutputEnabled && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-[rgba(47,102,229,0.06)] border border-[rgba(47,102,229,0.15)] px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-2 w-2 flex-shrink-0 rounded-full bg-[var(--brand)] animate-pulse" />
                  <span className="hidden truncate text-[12px] font-medium text-[var(--brand)] min-[480px]:inline">Conversation mode - replies are spoken, then the mic listens for yours</span>
                  <span className="truncate text-[12px] font-medium text-[var(--brand)] min-[480px]:hidden">Conversation mode</span>
                </div>
                <div className="flex flex-shrink-0 items-center gap-2">
                  <VoicePicker
                    value={voicePersona}
                    onChange={(id) => { setVoicePersona(id); savePersona(id); }}
                    direction="up"
                  />
                  <button
                    onClick={() => setVoiceOutputEnabled(false)}
                    className="whitespace-nowrap text-[11px] font-medium text-[rgba(47,102,229,0.6)] hover:text-[var(--brand)] transition-colors"
                  >
                    Turn off
                  </button>
                </div>
              </div>
            )}
            <ChatInput
              onSend={handleSend}
              onVoiceStart={() => setVoiceOutputEnabled(true)}
              micRef={micRef}
              disabled={isLoading || !selectedClient}
              placeholder={
                selectedClient
                  ? `Ask Jarvis about ${selectedClient.name}…`
                  : "Select a client to begin"
              }
            />
          </div>
        ) : null}
        <VoiceOutput
          text={lastAssistantMessage}
          enabled={voiceOutputEnabled}
          persona={voicePersona}
          onSpeechEnd={() => { if (voiceEnabledRef.current) micRef.current?.start(); }}
        />
      </div>

      {/* Mobile overlay backdrop - right */}
      {showHistory && historyOpen && (
        <button
          type="button"
          aria-label="Close history"
          className="fixed inset-0 z-20 w-full cursor-default border-0 bg-slate-900/24 backdrop-blur-[2px] lg:hidden"
          onClick={() => setHistoryOpen(false)}
        />
      )}

      {/* Column 3: Right History Panel */}
      <div
        aria-hidden={!historyOpen || !showHistory}
        className={cn(
          "flex-shrink-0 transition-[width] duration-200 ease-in-out overflow-hidden",
          "lg:relative fixed inset-y-0 right-0 z-30",
          showHistory && historyOpen ? "w-[85vw] sm:w-[260px]" : "w-0"
        )}
      >
        <ConversationHistory
          conversations={conversations}
          selectedId={selectedConversationId}
          onSelect={setSelectedConversationId}
          onNew={handleNewConversation}
          onDelete={handleDeleteConversation}
        />
      </div>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} onClientsChange={refreshClients} />
      <LoginModal isOpen={!isAuthenticated} authError={authError} />
    </div>
  );
}

// Shown in place of the chat thread when the admin hasn't enabled chat for
// this user yet (Chat Access tab). Every other module stays fully usable.
function ChatComingSoon() {
  return (
    <div className="flex h-full min-h-[60vh] flex-col items-center justify-center px-8 text-center">
      <div className="relative mb-6">
        <div aria-hidden="true" className="absolute -inset-8 rounded-full bg-[rgba(41,151,255,0.16)] blur-3xl" />
        <div className="relative flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-[1.75rem] border border-[rgba(193,209,236,1)] bg-[rgba(255,255,255,0.74)] shadow-[0_22px_50px_rgba(41,151,255,0.14)]">
          <MessageSquare size={28} className="text-[var(--brand)]" strokeWidth={1.3} />
        </div>
      </div>
      <span className="mb-3 inline-flex items-center rounded-full bg-[rgba(47,102,229,0.08)] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--brand)]">
        Coming soon
      </span>
      <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-slate-900">Jarvis is on its way</h2>
      <p className="mt-2 max-w-sm text-[13px] leading-relaxed text-slate-500">
        Jarvis isn&apos;t available on your account yet. Everything else in the
        sidebar works as usual - it&apos;ll light up here the moment it&apos;s ready for you.
      </p>
    </div>
  );
}

function EmptyState({ clientName, onSuggestion }: { clientName?: string; onSuggestion?: (text: string) => void }) {
  return (
    <div className="flex h-full min-h-[60vh] flex-col items-center justify-center px-8 text-center">
      <div className="relative mb-6">
        <div aria-hidden="true" className="absolute -inset-8 rounded-full bg-[rgba(41,151,255,0.16)] blur-3xl" />
        <div
          role="img"
          aria-label="Jarvis"
          className="relative flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-[1.75rem] border border-[rgba(193,209,236,1)] bg-[rgba(255,255,255,0.74)] shadow-[0_22px_50px_rgba(41,151,255,0.14)]"
        >
          <Gem size={28} className="text-[var(--brand)]" strokeWidth={1.3} />
        </div>
      </div>

      <div aria-hidden="true" className="mb-5 h-px w-16 bg-gradient-to-r from-transparent via-[rgba(41,151,255,0.5)] to-transparent" />

      <h2 className="mb-3 text-[22px] font-semibold tracking-[-0.03em] text-slate-900">
        {clientName ? `Jarvis · ${clientName}` : "Jarvis"}
      </h2>

      <p className="mb-8 max-w-[360px] text-[13px] leading-relaxed text-slate-600">
        Your HiddenGem Media marketing analyst. Ask about bookings, campaign performance,
        audience data, the knowledge base, or our team playbooks.
      </p>

      <div role="group" aria-label="Suggested questions" className="flex flex-wrap items-center justify-center gap-2.5">
        {["Occupancy rates", "Ad performance", "Campaign history"].map(
          (hint) => (
            <button
              type="button"
              key={hint}
              onClick={() => {
                const q = clientName
                  ? `Tell me about ${clientName}'s ${hint.toLowerCase()}`
                  : hint;
                onSuggestion?.(q);
              }}
              className="cursor-pointer rounded-full border border-[var(--border)] bg-[rgba(255,255,255,0.76)] px-3.5 py-2 text-[12px] font-medium text-slate-700 transition-colors hover:border-[rgba(41,151,255,0.35)] hover:bg-[rgba(255,255,255,0.92)] hover:text-[var(--brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-offset-2"
            >
              {hint}
            </button>
          )
        )}
      </div>

      <p className="mt-6 text-[12px] text-slate-600">
        Your AI learns with every conversation. 🤖
      </p>
    </div>
  );
}
