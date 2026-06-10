"use client";

import { useState, useEffect, useCallback } from "react";
import { Loader2, Home, BedDouble, Bath, DollarSign } from "lucide-react";

type Property = {
  id: string;
  name: string;
  bedrooms: number | null;
  bathrooms: number | null;
  base_price: number | null;
  currency: string | null;
  amenities: string[] | null;
  synced_at: string | null;
};

type Props = { clientId: string; clientName: string };

function formatPrice(price: number | null, currency: string | null) {
  if (price == null) return "-";
  const sym = currency?.toUpperCase() === "AUD" ? "A$" : currency?.toUpperCase() === "EUR" ? "€" : "$";
  return `${sym}${price.toLocaleString("en-AU", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function formatDate(d: string | null) {
  if (!d) return null;
  return new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

export default function PricingView({ clientId, clientName }: Props) {
  const [properties, setProperties] = useState<Property[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/properties`, {
        headers: { "X-Dashboard-Session": "1" },
      });
      const j = await res.json();
      setProperties(j.properties ?? []);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  const hasData = properties.length > 0;
  const avgPrice = hasData
    ? properties.filter((p) => p.base_price != null).reduce((s, p) => s + (p.base_price ?? 0), 0) /
      (properties.filter((p) => p.base_price != null).length || 1)
    : null;
  const currency = properties.find((p) => p.currency)?.currency ?? null;

  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="mb-6">
        <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Pricing</h2>
        <p className="mt-1 text-[13px] text-slate-500">Base nightly rates for {clientName}'s properties.</p>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 size={18} className="animate-spin text-[var(--brand)]" />
        </div>
      ) : !hasData ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm">
            <DollarSign size={20} className="text-slate-400" strokeWidth={1.5} />
          </div>
          <p className="text-[13px] font-medium text-slate-700">No properties synced yet</p>
          <p className="mt-1 text-[12px] text-slate-400">Connect a PMS and run a sync to see pricing data.</p>
        </div>
      ) : (
        <>
          {/* Summary cards */}
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <SummaryCard label="Properties" value={String(properties.length)} icon={Home} />
            <SummaryCard
              label="Avg nightly rate"
              value={avgPrice != null ? formatPrice(Math.round(avgPrice), currency) : "-"}
              icon={DollarSign}
            />
            <SummaryCard
              label="Price range"
              value={(() => {
                const priced = properties.filter((p) => p.base_price != null);
                if (!priced.length) return "-";
                const min = Math.min(...priced.map((p) => p.base_price!));
                const max = Math.max(...priced.map((p) => p.base_price!));
                return min === max ? formatPrice(min, currency) : `${formatPrice(min, currency)} – ${formatPrice(max, currency)}`;
              })()}
              icon={BarRange}
              className="col-span-2 sm:col-span-1"
            />
          </div>

          {/* Property list */}
          <div className="space-y-3">
            {properties.map((p) => (
              <div
                key={p.id}
                className="flex items-start gap-4 rounded-2xl border border-[var(--border)] bg-white p-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)] transition-shadow hover:shadow-[0_4px_16px_rgba(15,23,42,0.07)]"
              >
                {/* Icon */}
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl border border-[rgba(41,151,255,0.15)] bg-[rgba(41,151,255,0.07)]">
                  <Home size={16} className="text-[var(--brand)]" strokeWidth={1.75} />
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-semibold text-slate-900 truncate">{p.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {p.bedrooms != null && (
                      <span className="flex items-center gap-1 text-[12px] text-slate-500">
                        <BedDouble size={11} strokeWidth={1.75} />
                        {p.bedrooms} bed
                      </span>
                    )}
                    {p.bathrooms != null && (
                      <span className="flex items-center gap-1 text-[12px] text-slate-500">
                        <Bath size={11} strokeWidth={1.75} />
                        {p.bathrooms} bath
                      </span>
                    )}
                    {p.synced_at && (
                      <span className="text-[11px] text-slate-400">Updated {formatDate(p.synced_at)}</span>
                    )}
                  </div>
                  {p.amenities && p.amenities.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {p.amenities.slice(0, 5).map((a) => (
                        <span key={a} className="rounded-full border border-[var(--border)] bg-slate-50 px-2 py-0.5 text-[11px] text-slate-500">{a}</span>
                      ))}
                      {p.amenities.length > 5 && (
                        <span className="rounded-full border border-[var(--border)] bg-slate-50 px-2 py-0.5 text-[11px] text-slate-400">+{p.amenities.length - 5}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Price */}
                <div className="flex-shrink-0 text-right">
                  <p className="text-[18px] font-bold tracking-[-0.02em] text-slate-900">
                    {formatPrice(p.base_price, p.currency)}
                  </p>
                  <p className="text-[11px] text-slate-400">per night</p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function SummaryCard({ label, value, icon: Icon, className }: { label: string; value: string; icon: React.ElementType; className?: string }) {
  return (
    <div className={`rounded-2xl border border-[var(--border)] bg-white p-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)] ${className ?? ""}`}>
      <div className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg border border-[rgba(41,151,255,0.15)] bg-[rgba(41,151,255,0.07)]">
        <Icon size={13} className="text-[var(--brand)]" strokeWidth={2} />
      </div>
      <p className="text-[18px] font-bold tracking-[-0.02em] text-slate-900">{value}</p>
      <p className="mt-0.5 text-[11px] text-slate-500">{label}</p>
    </div>
  );
}

function BarRange({ size, className, strokeWidth }: { size?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg width={size ?? 16} height={size ?? 16} viewBox="0 0 16 16" fill="none" className={className} strokeWidth={strokeWidth ?? 1.75} stroke="currentColor" strokeLinecap="round">
      <line x1="2" y1="8" x2="14" y2="8" />
      <line x1="2" y1="5" x2="2" y2="11" />
      <line x1="14" y1="5" x2="14" y2="11" />
    </svg>
  );
}
