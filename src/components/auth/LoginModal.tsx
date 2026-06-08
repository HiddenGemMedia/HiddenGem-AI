"use client";

import { useState } from "react";
import { Gem } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

export default function LoginModal({ isOpen, authError }: { isOpen: boolean; authError?: string | null }) {
  const [loading, setLoading] = useState(false);

  if (!isOpen) return null;

  async function signInWithGoogle() {
    setLoading(true);
    const supabase = getSupabaseBrowserClient();
    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
      },
    });
    // Page navigates away — no need to setLoading(false)
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-md">
      <div className="animate-slide-up w-full sm:max-w-[400px] sm:mx-4 rounded-t-3xl sm:rounded-3xl bg-white shadow-[0_-20px_60px_rgba(15,23,42,0.18)] sm:shadow-[0_40px_120px_rgba(15,23,42,0.22)] p-6 sm:p-8 text-center">

        {/* Gem icon */}
        <div className="relative mx-auto mb-5 sm:mb-6 flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center">
          <div aria-hidden className="absolute -inset-6 rounded-full bg-[rgba(41,151,255,0.16)] blur-3xl" />
          <div className="relative flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-[1.25rem] sm:rounded-[1.375rem] border border-[rgba(193,209,236,1)] bg-white shadow-[0_22px_50px_rgba(41,151,255,0.14)]">
            <Gem size={22} className="text-[var(--brand)] sm:hidden" strokeWidth={1.3} />
            <Gem size={26} className="text-[var(--brand)] hidden sm:block" strokeWidth={1.3} />
          </div>
        </div>

        <h1 className="text-[20px] sm:text-[22px] font-semibold tracking-[-0.03em] text-slate-900">HiddenGem AI</h1>
        <p className="mt-2 text-[13px] text-slate-600">Sign in to access your dashboard</p>

        {authError === "domain" && (
          <div className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-[13px] text-red-700">
            Only @hiddengem.media accounts are permitted.
          </div>
        )}
        {authError === "retry" && (
          <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-[13px] text-amber-800">
            Sign-in was interrupted. Please try again.
          </div>
        )}

        <button
          onClick={signInWithGoogle}
          disabled={loading}
          className="mt-5 sm:mt-6 flex w-full items-center justify-center gap-3 rounded-xl bg-[var(--brand)] px-4 py-3.5 sm:py-3 text-[15px] sm:text-[14px] font-semibold text-white shadow-[0_4px_14px_rgba(41,151,255,0.35)] transition-all hover:bg-[#1579d6] active:scale-[0.98] disabled:opacity-60"
        >
          {/* Google G SVG */}
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
            <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z" fill="white" fillOpacity=".9"/>
            <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z" fill="white" fillOpacity=".75"/>
            <path d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z" fill="white" fillOpacity=".6"/>
            <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z" fill="white" fillOpacity=".75"/>
          </svg>
          {loading ? "Redirecting…" : "Sign in with Google"}
        </button>

        <p className="mt-4 sm:mt-5 text-[12px] text-slate-500 pb-safe">Restricted to the HiddenGem Team</p>
      </div>
    </div>
  );
}
