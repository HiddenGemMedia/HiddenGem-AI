import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Jarvis — Ops Agent | HiddenGem AI",
};

export default function AgentsLayout({ children }: { children: React.ReactNode }) {
  return <div className="h-full">{children}</div>;
}
