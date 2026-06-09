"use client";

const LABELS: Record<string, string> = {
  manage_tasks: "Managing tasks",
  list_calendar_events: "Checking calendar",
  create_calendar_event: "Creating calendar event",
  send_email: "Drafting email",
  search_emails: "Searching inbox",
  search_drive: "Searching Drive",
  save_memory: "Saving to memory",
  search_web: "Searching web",
};

export default function ToolActivity({ tools }: { tools: string[] }) {
  if (!tools.length) return null;
  return (
    <div className="flex flex-col gap-1 mb-2 px-1">
      {tools.map((tool, i) => (
        <div key={i} className="flex items-center gap-2 text-xs text-[var(--brand)]">
          <span className="flex gap-0.5 items-end">
            {[0, 1, 2].map((j) => (
              <span
                key={j}
                className="w-1 rounded-full bg-[var(--brand)] animate-bounce"
                style={{ height: `${6 + j * 2}px`, animationDelay: `${j * 0.1}s` }}
              />
            ))}
          </span>
          <span className="opacity-80">{LABELS[tool] ?? tool}</span>
        </div>
      ))}
    </div>
  );
}
