import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Fraunces } from "next/font/google";
import Script from "next/script";
import { Suspense } from "react";
import PostHogProvider from "@/components/posthog-provider";
import "./globals.css";

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  axes: ["SOFT", "WONK", "opsz"],
  style: ["normal", "italic"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Xvault Studio | AI Writing Studio for Novelists",
    template: "%s | Xvault Studio",
  },
  description:
    "A browser-based writing studio for novelists. Your AI co-author lives alongside your canvas, loaded with your entire manuscript, so it always knows your characters, your world, and where the story is going. Free 14-day trial, no credit card.",
  keywords: [
    // Primary — high-volume, high-intent
    "AI novel writing software",
    "AI writing tool for novelists",
    "novel writing app",
    "fiction writing software",
    "AI writing assistant for authors",
    "AI co-author for fiction",

    // Feature-specific long-tail
    "AI that reads your entire manuscript",
    "story bible software for writers",
    "world building software for novelists",
    "character tracker for fiction writers",
    "plot thread tracker for novels",
    "manuscript-aware AI writing assistant",
    "AI ghostwriting for fiction",
    "novel planning and drafting software",
    "character consistency AI for writers",
    "novel writing studio online",
    "browser-based novel writing software",
    "AI story bible with semantic search",
    "automatic character extraction from manuscript",
    "world board for novels",
    "zen writing mode for authors",
    "global character rename tool",
    "dead branch detection fiction",

    // Competitor alternatives (people searching for these are your audience)
    "Sudowrite alternative",
    "NovelAI alternative",
    "NovelCrafter alternative",
    "Scrivener alternative online",
    "Plottr alternative",

    // Audience / use-case
    "NaNoWriMo writing app",
    "writing app for fiction authors",
    "indie author writing software",
    "self-publishing writing tool",
    "fantasy novel writing software",
    "AI writing tool for book authors",
    "novel writing tool free trial",

    // Brand
    "xvault studio",
    "xvault",
  ],
  authors: [{ name: "Xvault Studio", url: "https://xvaultstudio.tech" }],
  creator: "Xvault Studio",
  metadataBase: new URL("https://xvaultstudio.tech"),
  openGraph: {
    title: "Xvault Studio | AI Writing Studio for Novelists",
    description:
      "Write your novel with AI that actually knows your story. Your AI co-author lives alongside your canvas, loaded with your entire manuscript. Free 14-day trial.",
    url: "https://xvaultstudio.tech",
    siteName: "Xvault Studio",
    type: "website",
    locale: "en_US",
    images: [
      {
        url: "/social/xvault-og-story-remembered.png?v=20261005",
        width: 1733,
        height: 907,
        alt: "Xvault Studio | Your story, remembered",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Xvault Studio | AI Writing Studio for Novelists",
    description:
      "Write your novel with AI that actually knows your story. Your AI co-author lives alongside your canvas, loaded with your entire manuscript. Free 14-day trial.",
    images: ["/social/xvault-og-story-remembered.png?v=20261005"],
  },
  robots: { index: true, follow: true },
  icons: {
    icon: "/XVault.svg",
    shortcut: "/XVault.svg",
    apple: "/XVault.svg",
  },
};

const softwareSchema = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Xvault Studio",
  applicationCategory: "WritingApplication",
  applicationSubCategory: "Fiction Writing Software",
  operatingSystem: "Any (browser-based)",
  description:
    "An AI co-author for fiction writers that reads your entire manuscript before it says a word. Features AI ghost writing in your voice, automatic world board entity extraction, story bible with semantic search, plot thread tracking with dead-branch detection, and global character rename across your full manuscript.",
  url: "https://xvaultstudio.tech",
  featureList: [
    "AI co-author that reads your full manuscript (Alex)",
    "Cursor-aware prose generation in your voice",
    "World board: automatic character, location, and faction extraction",
    "Story bible with semantic search across your manuscript",
    "Plot thread tracking and dead-branch detection",
    "Global character rename with context and voice preservation",
    "14-day free trial with 100 AI credits included",
    "Browser-based, no download or installation required",
    "Auto-saves every 2 seconds",
  ],
  browserRequirements: "Requires a modern web browser (Chrome, Firefox, Safari, or Edge)",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
    description: "Free to start: 100 AI credits included in 14-day trial, no credit card required",
  },
  publisher: {
    "@type": "Organization",
    name: "Xvault Studio",
    url: "https://xvaultstudio.tech",
  },
};

const organizationSchema = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "Xvault Studio",
  url: "https://xvaultstudio.tech",
  logo: "https://xvaultstudio.tech/XVault.svg",
  description:
    "Xvault Studio builds AI writing tools for fiction authors. Our flagship product gives novelists an AI co-author that reads their entire manuscript before offering suggestions.",
  foundingDate: "2026",
};

const websiteSchema = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Xvault Studio",
  url: "https://xvaultstudio.tech",
  description:
    "AI co-author for fiction writers: reads your entire manuscript before it says a word.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${GeistSans.variable} ${GeistMono.variable} ${fraunces.variable} antialiased`}
      >
        <Suspense>
          <PostHogProvider>
            {children}
          </PostHogProvider>
        </Suspense>
        <Script
          id="schema-software"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareSchema) }}
        />
        <Script
          id="schema-organization"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationSchema) }}
        />
        <Script
          id="schema-website"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteSchema) }}
        />
      </body>
    </html>
  );
}
