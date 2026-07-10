import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { Geist_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-body",
  subsets: ["latin"],
  display: "swap",
  weight: ["400", "500", "600", "700"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef4fd" },
    { media: "(prefers-color-scheme: dark)", color: "#0f172a" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL("https://hiddengem-ai.netlify.app"),
  title: { default: "HiddenGem AI", template: "%s · HiddenGem AI" },
  description: "Intelligent client assistant platform",
  applicationName: "HiddenGem AI",
  // Private client dashboard: stay OUT of search + AI crawler indexes.
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "HiddenGem AI" },
  // OG/Twitter still render for shared links (Slack/iMessage previews) even while noindex.
  openGraph: {
    type: "website",
    siteName: "HiddenGem AI",
    title: "HiddenGem AI",
    description: "Intelligent client assistant platform",
    url: "/",
  },
  twitter: { card: "summary", title: "HiddenGem AI", description: "Intelligent client assistant platform" },
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="h-full" suppressHydrationWarning>{children}</body>
    </html>
  );
}
