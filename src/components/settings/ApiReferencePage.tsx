"use client";

import { useState } from "react";
import { Copy, Check, ChevronDown, ChevronRight, Zap, MessageSquare, BookOpen, BarChart2, Webhook, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

const BASE_URL = "https://your-domain.netlify.app";

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        });
      }}
      className="flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-slate-200 transition-colors"
    >
      {copied ? <Check size={11} strokeWidth={2.5} /> : <Copy size={11} strokeWidth={2} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function CodeBlock({ code, lang = "bash" }: { code: string; lang?: string }) {
  return (
    <div className="rounded-xl bg-[#0f1117] border border-[rgba(255,255,255,0.07)] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[rgba(255,255,255,0.07)]">
        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">{lang}</span>
        <CopyButton text={code} />
      </div>
      <pre className="px-4 py-3.5 text-[12px] leading-[1.7] text-slate-300 overflow-x-auto font-mono whitespace-pre">{code}</pre>
    </div>
  );
}

function Badge({ method }: { method: string }) {
  const colors: Record<string, string> = {
    GET:    "bg-[rgba(48,209,88,0.12)] text-[#30d158] border-[rgba(48,209,88,0.25)]",
    POST:   "bg-[rgba(47,102,229,0.12)] text-[#6b93f5] border-[rgba(47,102,229,0.25)]",
    PATCH:  "bg-[rgba(255,159,10,0.12)] text-[#ff9f0a] border-[rgba(255,159,10,0.25)]",
    DELETE: "bg-[rgba(255,69,58,0.12)] text-[#ff453a] border-[rgba(255,69,58,0.25)]",
  };
  return (
    <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-bold font-mono tracking-wider", colors[method] ?? colors.GET)}>
      {method}
    </span>
  );
}

type EndpointProps = {
  method: string;
  path: string;
  description: string;
  scopes?: string[];
  params?: { name: string; type: string; required?: boolean; description: string }[];
  body?: { name: string; type: string; required?: boolean; description: string }[];
  example: { request: string; response: string };
  returns: string;
};

function Endpoint({ method, path, description, scopes, params, body, example, returns }: EndpointProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-white overflow-hidden shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-slate-50 transition-colors"
      >
        <Badge method={method} />
        <code className="flex-1 text-[13px] font-mono font-semibold text-slate-800">{path}</code>
        <span className="hidden sm:block text-[12px] text-slate-500 flex-shrink-0 max-w-[260px] truncate">{description}</span>
        {open ? <ChevronDown size={14} className="text-slate-400 flex-shrink-0" /> : <ChevronRight size={14} className="text-slate-400 flex-shrink-0" />}
      </button>

      {open && (
        <div className="border-t border-[var(--border)] px-5 py-5 space-y-5 bg-[#fafbff]">
          <p className="text-[13px] text-slate-600 leading-relaxed">{description}</p>

          {scopes && (
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400 mb-2">Required scope</p>
              <div className="flex gap-2 flex-wrap">
                {scopes.map((s) => (
                  <span key={s} className="inline-flex items-center rounded-md border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] px-2 py-0.5 text-[12px] font-mono font-semibold text-[var(--brand)]">{s}</span>
                ))}
              </div>
            </div>
          )}

          {params && (
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400 mb-2">Query parameters</p>
              <div className="rounded-xl border border-[var(--border)] overflow-hidden">
                {params.map((p, i) => (
                  <div key={p.name} className={cn("grid px-4 py-3 gap-x-4", "sm:grid-cols-[120px_80px_1fr]", i < params.length - 1 && "border-b border-[var(--border)]")}>
                    <code className="text-[12px] font-mono font-semibold text-slate-800">{p.name}</code>
                    <span className="text-[11px] font-mono text-slate-400">{p.type}{p.required ? <span className="ml-1 text-red-400">*</span> : ""}</span>
                    <span className="text-[12px] text-slate-600 col-span-full sm:col-span-1 mt-0.5 sm:mt-0">{p.description}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {body && (
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400 mb-2">Request body (JSON)</p>
              <div className="rounded-xl border border-[var(--border)] overflow-hidden">
                {body.map((b, i) => (
                  <div key={b.name} className={cn("grid px-4 py-3 gap-x-4", "sm:grid-cols-[160px_80px_1fr]", i < body.length - 1 && "border-b border-[var(--border)]")}>
                    <code className="text-[12px] font-mono font-semibold text-slate-800">{b.name}{b.required ? <span className="ml-1 text-red-400">*</span> : ""}</code>
                    <span className="text-[11px] font-mono text-slate-400">{b.type}</span>
                    <span className="text-[12px] text-slate-600 col-span-full sm:col-span-1 mt-0.5 sm:mt-0">{b.description}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400 mb-2">Returns</p>
            <p className="text-[12px] text-slate-600">{returns}</p>
          </div>

          <div className="space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">Example</p>
            <CodeBlock code={example.request} lang="curl" />
            <CodeBlock code={example.response} lang="json" />
          </div>
        </div>
      )}
    </div>
  );
}

const ENDPOINTS: EndpointProps[] = [
  {
    method: "POST",
    path: "/api/v1/chat",
    description: "Send a message to the AI assistant for the client associated with your API key. Supports streaming and file attachments.",
    scopes: ["chat", "*"],
    body: [
      { name: "message", type: "string", required: true, description: "The message to send to the AI." },
      { name: "conversation_id", type: "string", description: "Resume an existing conversation. Omit to start a new one." },
      { name: "stream", type: "boolean", description: "Stream the response as server-sent events (default: false)." },
    ],
    returns: "When stream: false - { message, conversation_id, input_tokens, output_tokens }. When stream: true - text/event-stream with delta events.",
    example: {
      request: `curl -X POST ${BASE_URL}/api/v1/chat \\
  -H "Authorization: Bearer hgm_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "message": "What was our occupancy rate last month?",
    "stream": false
  }'`,
      response: `{
  "message": "Your occupancy rate in April was 71.4%, up from 64.2% in March...",
  "conversation_id": "conv_abc123",
  "input_tokens": 1842,
  "output_tokens": 187
}`,
    },
  },
  {
    method: "GET",
    path: "/api/v1/knowledge",
    description: "Semantic search across the client's indexed knowledge base documents (brand guidelines, SOPs, property info, etc.).",
    scopes: ["read", "*"],
    params: [
      { name: "q", type: "string", required: true, description: "The search query." },
      { name: "limit", type: "number", description: "Max results to return (default: 5, max: 20)." },
    ],
    returns: "{ results: Array<{ content, source, score }> } - ranked by semantic similarity.",
    example: {
      request: `curl "${BASE_URL}/api/v1/knowledge?q=cancellation+policy&limit=3" \\
  -H "Authorization: Bearer hgm_your_api_key"`,
      response: `{
  "results": [
    {
      "content": "Cancellations made 30+ days before check-in receive a full refund...",
      "source": "Guest Policies Doc",
      "score": 0.94
    },
    {
      "content": "For cancellations within 7 days, no refund is issued...",
      "source": "Guest Policies Doc",
      "score": 0.87
    }
  ]
}`,
    },
  },
  {
    method: "POST",
    path: "/api/v1/pms/sync",
    description: "Trigger a full PMS data sync for the client. Pulls properties, bookings (last 6 months), and derives daily occupancy, ADR, and RevPAR metrics. Runs in the background - returns immediately.",
    scopes: ["*"],
    returns: "{ started: boolean, message?: string } - started: true if the sync was queued. Returns started: false if a sync is already in progress.",
    example: {
      request: `curl -X POST ${BASE_URL}/api/v1/pms/sync \\
  -H "Authorization: Bearer hgm_your_api_key"`,
      response: `{
  "started": true
}`,
    },
  },
  {
    method: "GET",
    path: "/api/v1/usage",
    description: "Retrieve token usage and estimated cost for the client over a given period. Useful for monitoring AI consumption.",
    scopes: ["read", "*"],
    params: [
      { name: "period", type: "string", description: "Lookback window. Options: 7d, 30d, 90d (default: 30d)." },
    ],
    returns: "{ period_days, messages_count, input_tokens, output_tokens, estimated_cost_usd }",
    example: {
      request: `curl "${BASE_URL}/api/v1/usage?period=30d" \\
  -H "Authorization: Bearer hgm_your_api_key"`,
      response: `{
  "period_days": 30,
  "messages_count": 142,
  "input_tokens": 284000,
  "output_tokens": 38400,
  "estimated_cost_usd": 1.43
}`,
    },
  },
  {
    method: "GET",
    path: "/api/v1/webhooks",
    description: "List all webhook endpoints configured for this client.",
    scopes: ["*"],
    returns: "Array of webhook endpoint objects: { id, name, url, events, is_active, created_at }",
    example: {
      request: `curl "${BASE_URL}/api/v1/webhooks" \\
  -H "Authorization: Bearer hgm_your_api_key"`,
      response: `[
  {
    "id": "wh_abc123",
    "name": "My server",
    "url": "https://myserver.com/webhooks/hiddengem",
    "events": ["chat.completed", "sync.pms.finished"],
    "is_active": true,
    "created_at": "2026-05-01T10:00:00Z"
  }
]`,
    },
  },
  {
    method: "POST",
    path: "/api/v1/webhooks",
    description: "Register a new webhook endpoint to receive real-time event notifications.",
    scopes: ["*"],
    body: [
      { name: "url", type: "string", required: true, description: "The HTTPS endpoint that will receive POST requests." },
      { name: "events", type: "string[]", required: true, description: "Array of event types to subscribe to." },
      { name: "name", type: "string", description: "A label for this endpoint." },
      { name: "secret", type: "string", description: "Optional signing secret - included as X-Webhook-Secret header on deliveries." },
    ],
    returns: "The created webhook endpoint object.",
    example: {
      request: `curl -X POST ${BASE_URL}/api/v1/webhooks \\
  -H "Authorization: Bearer hgm_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "url": "https://myserver.com/webhooks/hgm",
    "events": ["chat.completed", "sync.pms.finished"],
    "name": "My automation",
    "secret": "whsec_mysecret"
  }'`,
      response: `{
  "id": "wh_xyz789",
  "name": "My automation",
  "url": "https://myserver.com/webhooks/hgm",
  "events": ["chat.completed", "sync.pms.finished"],
  "is_active": true,
  "created_at": "2026-05-29T12:00:00Z"
}`,
    },
  },
];

const WEBHOOK_EVENTS = [
  { event: "chat.completed", description: "Fired after each AI response. Payload includes the message, conversation_id, and token counts." },
  { event: "sync.pms.finished", description: "Fired when a PMS sync completes. Payload includes counts of properties and bookings synced." },
  { event: "sync.meta.finished", description: "Fired when a Meta Ads sync completes. Payload includes campaign and insight counts." },
  { event: "document.ready", description: "Fired when a knowledge base document finishes processing and is ready for search." },
  { event: "document.error", description: "Fired when a knowledge base document fails to process. Payload includes the error message." },
];

export default function ApiReferencePage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-3xl space-y-8 py-1 pb-10">

        {/* Header */}
        <div>
          <h2 className="text-[22px] font-semibold tracking-[-0.03em] text-slate-900">API Reference</h2>
          <p className="mt-1.5 text-[13px] text-slate-500 leading-relaxed">
            Build integrations with the HiddenGem AI platform. All endpoints return JSON and accept JSON request bodies.
          </p>
        </div>

        {/* Authentication */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[rgba(47,102,229,0.1)]">
              <Zap size={14} className="text-[var(--brand)]" strokeWidth={2} />
            </div>
            <h3 className="text-[16px] font-semibold text-slate-900">Authentication</h3>
          </div>
          <p className="text-[13px] text-slate-600 leading-relaxed">
            All API requests require an API key passed in the <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-800">Authorization</code> header. API keys are scoped to a single client and begin with <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-800">hgm_</code>.
          </p>
          <CodeBlock lang="http" code={`Authorization: Bearer hgm_your_api_key_here`} />
          <div className="rounded-xl border border-[rgba(255,159,10,0.25)] bg-[rgba(255,159,10,0.06)] px-4 py-3">
            <p className="text-[12px] text-amber-700 leading-relaxed">
              <strong>Keep your API key secret.</strong> Never expose it in client-side code or public repositories. Contact Leshan at leshan@hiddengem.media to generate a key.
            </p>
          </div>
        </section>

        {/* Base URL */}
        <section className="space-y-3">
          <h3 className="text-[14px] font-semibold text-slate-900">Base URL</h3>
          <CodeBlock lang="http" code={`${BASE_URL}/api/v1`} />
          <p className="text-[12px] text-slate-500">All endpoints below are relative to this base URL.</p>
        </section>

        {/* Rate limits */}
        <section className="space-y-3">
          <h3 className="text-[14px] font-semibold text-slate-900">Rate limits</h3>
          <p className="text-[13px] text-slate-600 leading-relaxed">
            Requests are rate-limited per API key using a sliding window. The default limit is <strong>60 requests per minute</strong>. Exceeding the limit returns HTTP <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">429</code>. Custom limits are configurable - contact Leshan to adjust.
          </p>
        </section>

        {/* Errors */}
        <section className="space-y-3">
          <h3 className="text-[14px] font-semibold text-slate-900">Errors</h3>
          <p className="text-[13px] text-slate-600 leading-relaxed">All errors return a JSON body with a <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">code</code> and <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">error</code> field:</p>
          <CodeBlock lang="json" code={`{
  "code": "UNAUTHORIZED",
  "error": "Invalid or missing API key"
}`} />
          <div className="rounded-xl border border-[var(--border)] overflow-hidden">
            {[
              ["401", "UNAUTHORIZED", "Missing or invalid API key."],
              ["403", "FORBIDDEN", "Valid key but insufficient scope for this endpoint."],
              ["400", "BAD_REQUEST", "Malformed JSON or missing required field."],
              ["429", "RATE_LIMITED", "Too many requests. Slow down and retry."],
              ["500", "INTERNAL_ERROR", "Something went wrong on the server."],
            ].map(([status, code, desc], i, arr) => (
              <div key={code} className={cn("grid grid-cols-[60px_160px_1fr] items-start px-4 py-3 text-[12px]", i < arr.length - 1 && "border-b border-[var(--border)]")}>
                <span className="font-mono font-bold text-slate-700">{status}</span>
                <code className="font-mono text-red-500">{code}</code>
                <span className="text-slate-600">{desc}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Endpoints */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[rgba(47,102,229,0.1)]">
              <MessageSquare size={14} className="text-[var(--brand)]" strokeWidth={2} />
            </div>
            <h3 className="text-[16px] font-semibold text-slate-900">Endpoints</h3>
          </div>
          <p className="text-[12px] text-slate-500">Click any endpoint to expand its full documentation and examples.</p>
          <div className="space-y-2.5">
            {ENDPOINTS.map((ep) => (
              <Endpoint key={ep.method + ep.path} {...ep} />
            ))}
          </div>
        </section>

        {/* Webhooks */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[rgba(47,102,229,0.1)]">
              <Webhook size={14} className="text-[var(--brand)]" strokeWidth={2} />
            </div>
            <h3 className="text-[16px] font-semibold text-slate-900">Webhook events</h3>
          </div>
          <p className="text-[13px] text-slate-600 leading-relaxed">
            HiddenGem Media sends a <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">POST</code> request to your registered URL when events occur. Each delivery includes a JSON body with <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">event</code>, <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">tenant_id</code>, <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">timestamp</code>, and <code className="text-[12px] font-mono bg-slate-100 px-1.5 py-0.5 rounded">data</code> fields.
          </p>
          <div className="rounded-xl border border-[var(--border)] overflow-hidden">
            {WEBHOOK_EVENTS.map((e, i) => (
              <div key={e.event} className={cn("grid sm:grid-cols-[220px_1fr] items-start px-4 py-3 gap-2 text-[12px]", i < WEBHOOK_EVENTS.length - 1 && "border-b border-[var(--border)]")}>
                <code className="font-mono font-semibold text-[var(--brand)]">{e.event}</code>
                <span className="text-slate-600">{e.description}</span>
              </div>
            ))}
          </div>
          <CodeBlock lang="json" code={`// Example webhook payload - chat.completed
{
  "event": "chat.completed",
  "tenant_id": "uuid-of-your-client",
  "timestamp": "2026-05-29T14:32:01Z",
  "data": {
    "conversation_id": "conv_abc123",
    "message": "Your occupancy rate in April was 71.4%...",
    "input_tokens": 1842,
    "output_tokens": 187
  }
}`} />
        </section>

        {/* Quick start */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[rgba(47,102,229,0.1)]">
              <RefreshCw size={14} className="text-[var(--brand)]" strokeWidth={2} />
            </div>
            <h3 className="text-[16px] font-semibold text-slate-900">Quick start - JavaScript</h3>
          </div>
          <CodeBlock lang="javascript" code={`const API_KEY = "hgm_your_api_key";
const BASE = "${BASE_URL}/api/v1";

async function askAI(question) {
  const res = await fetch(\`\${BASE}/chat\`, {
    method: "POST",
    headers: {
      "Authorization": \`Bearer \${API_KEY}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ message: question }),
  });

  const { message, conversation_id } = await res.json();
  return { message, conversation_id };
}

// Ask the AI a question
const { message, conversation_id } = await askAI(
  "What was our occupancy rate last month?"
);
console.log(message);

// Continue the conversation
const followUp = await fetch(\`\${BASE}/chat\`, {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    message: "How does that compare to the same month last year?",
    conversation_id, // pass back the id to continue the thread
  }),
});`} />
        </section>

        {/* Support */}
        <div className="rounded-2xl border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.04)] px-5 py-4">
          <p className="text-[13px] text-slate-700 leading-relaxed">
            <strong className="text-slate-900">Need an API key or have a question?</strong><br />
            Contact Leshan at <a href="mailto:leshan@hiddengem.media" className="text-[var(--brand)] hover:underline font-medium">leshan@hiddengem.media</a>. Include your client name and what you're building.
          </p>
        </div>
      </div>
    </div>
  );
}
