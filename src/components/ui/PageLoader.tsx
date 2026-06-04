export function PageLoader({ label }: { label: string }) {
  return (
    <div className="h-full overflow-y-auto bg-[#eef4fd] flex items-center justify-center min-h-[60vh]">
      <div className="flex items-center gap-2 text-[13px] text-slate-500">
        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[var(--brand)] border-t-transparent" />
        {label}
      </div>
    </div>
  );
}
