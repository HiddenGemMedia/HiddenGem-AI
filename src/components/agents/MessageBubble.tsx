"use client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

export default function MessageBubble({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end mb-4">
        <div className="max-w-[78%] bg-[var(--brand)] text-white px-4 py-2.5 rounded-2xl rounded-br-sm text-sm leading-relaxed shadow-sm">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className="flex justify-start mb-4">
      <div className="flex gap-2.5 max-w-[85%]">
        {/* Aria avatar */}
        <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[var(--brand)] to-[var(--brand-purple)] flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm">
          <span className="text-white text-[10px] font-bold">A</span>
        </div>
        <div className="bg-white border border-[var(--border)] px-4 py-3 rounded-2xl rounded-bl-sm text-sm leading-relaxed text-[var(--foreground)] shadow-sm">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              p: ({ children }) => <p className="mb-1.5 last:mb-0">{children}</p>,
              ul: ({ children }) => <ul className="list-disc pl-4 my-1 space-y-0.5">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal pl-4 my-1 space-y-0.5">{children}</ol>,
              li: ({ children }) => <li className="leading-snug">{children}</li>,
              strong: ({ children }) => <strong className="font-semibold text-[var(--foreground)]">{children}</strong>,
              code: ({ children }) => <code className="bg-slate-100 text-slate-700 px-1 py-0.5 rounded text-xs font-mono">{children}</code>,
              table: ({ children }) => <table className="text-xs border-collapse my-2 w-full">{children}</table>,
              th: ({ children }) => <th className="border border-[var(--border)] bg-slate-50 px-2 py-1 text-left font-medium">{children}</th>,
              td: ({ children }) => <td className="border border-[var(--border)] px-2 py-1">{children}</td>,
            }}
          >
            {message.content}
          </ReactMarkdown>
        </div>
      </div>
    </div>
  );
}
