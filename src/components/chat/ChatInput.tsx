"use client";

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  type KeyboardEvent,
} from "react";
import { ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";

type Props = {
  onSend: (message: string) => void;
  disabled?: boolean;
  placeholder?: string;
};

export default function ChatInput({ onSend, disabled, placeholder }: Props) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }, [value]);

  const handleSend = useCallback(() => {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [value, disabled, onSend]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
  );

  const canSend = value.trim().length > 0 && !disabled;

  return (
    <div>
      <div
        className={cn(
          "flex items-end gap-3 rounded-[1.6rem] border border-[var(--border)] bg-[rgba(255,255,255,0.84)] px-4 pb-3.5 pt-3.5 shadow-[0_18px_40px_rgba(15,23,42,0.06)] backdrop-blur-xl",
          "focus-within:border-[rgba(41,151,255,0.32)] transition-colors duration-150",
          disabled && "opacity-50 cursor-not-allowed"
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          placeholder={placeholder ?? "Ask anything…"}
          aria-label={placeholder ?? "Chat message"}
          rows={1}
          className={cn(
            "flex-1 bg-transparent text-[14px] text-slate-900 placeholder:text-slate-400",
            "outline-none resize-none leading-[1.65]",
            "min-h-[24px] max-h-[180px]",
            disabled && "cursor-not-allowed"
          )}
        />
        <button
          onClick={handleSend}
          disabled={!canSend}
          aria-label="Send message"
          className={
            canSend
              ? "flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-[#2997ff] text-white shadow-lg shadow-[#2997ff]/20 transition-all active:scale-95 hover:bg-[#1579d6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)]"
              : "flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-400 cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)]"
          }
        >
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
      </div>
      <p className="mt-2 select-none text-center text-[12px] text-slate-500">
        <kbd className="rounded bg-white/70 px-1.5 py-0.5 text-[11px] text-slate-500">
          ⌘
        </kbd>{" "}
        <kbd className="rounded bg-white/70 px-1.5 py-0.5 text-[11px] text-slate-500">
          ↵
        </kbd>{" "}
        to send
      </p>
    </div>
  );
}
