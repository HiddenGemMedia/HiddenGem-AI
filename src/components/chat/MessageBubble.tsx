import { Gem } from "lucide-react";
import type { Message } from "./ChatInterface";
import type { ReactNode } from "react";

type Props = {
  message: Message;
  isStreaming?: boolean;
};

function formatTime(dateStr: string) {
  return new Date(dateStr).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function renderMarkdown(content: string): ReactNode[] {
  return content.split("\n\n").map((block, i) => {
    const parts = block.split(/(\*\*[^*]+\*\*)/g);
    const inline = parts.map((part, j) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={j} className="font-semibold text-slate-900">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <span key={j}>{part}</span>;
    });
    return (
      <p key={i} className={i > 0 ? "mt-3 leading-[1.75]" : "leading-[1.75]"}>
        {inline}
      </p>
    );
  });
}

export default function MessageBubble({ message, isStreaming }: Props) {
  const isUser = message.role === "user";

  if (isUser) {
    return (
      <div className="flex justify-end mb-6 animate-fade-in">
        <div className="max-w-[70%]">
          <div className="rounded-2xl rounded-tr-sm border border-[rgba(41,151,255,0.2)] bg-[linear-gradient(145deg,rgba(41,151,255,0.14)_0%,rgba(191,90,242,0.1)_100%)] px-4 py-3 shadow-[0_18px_36px_rgba(41,151,255,0.08)]">
            <p className="whitespace-pre-wrap text-[14px] leading-[1.75] text-slate-900">
              {message.content}
            </p>
          </div>
          <p className="mt-1.5 pr-1 text-right text-[12px] text-slate-500">
            {formatTime(message.created_at)}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div aria-live={isStreaming ? "polite" : undefined} className="flex justify-start mb-6 animate-fade-in">
      <div className="flex gap-3 max-w-[82%]">
        {/* Avatar */}
        <div aria-hidden="true" className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg border border-[rgba(193,209,236,1)] bg-[rgba(255,255,255,0.84)]">
          <Gem size={12} className="text-[var(--brand)]" strokeWidth={1.5} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="rounded-2xl rounded-tl-sm border border-[var(--border)] bg-[rgba(255,255,255,0.78)] px-4 py-3 shadow-[0_14px_28px_rgba(15,23,42,0.05)] backdrop-blur-xl">
            <div className="text-[14px] leading-[1.75] text-slate-700">
              {isStreaming && message.content === "" ? (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-[var(--brand)]"
                    style={{ animationDelay: "0ms" }}
                  />
                  <span
                    className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-[var(--brand)]"
                    style={{ animationDelay: "200ms" }}
                  />
                  <span
                    className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-[var(--brand)]"
                    style={{ animationDelay: "400ms" }}
                  />
                </span>
              ) : (
                <>
                  {renderMarkdown(message.content)}
                  {isStreaming && (
                    <span className="ml-0.5 inline-block h-[14px] w-[2px] animate-cursor rounded-full bg-[rgba(41,151,255,0.45)] align-middle" />
                  )}
                </>
              )}
            </div>
          </div>
          <p className="mt-1.5 pl-1 text-[12px] text-slate-500">
            {isStreaming ? "Responding…" : formatTime(message.created_at)}
          </p>
        </div>
      </div>
    </div>
  );
}
