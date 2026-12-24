import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { Providers } from "./providers";
import { siteUrl } from "@/lib/siteUrl";

import { PageTransition } from "@/components/layout/PageTransition";
import { NoiseOverlay } from "@/components/ui/NoiseOverlay";
import { SessionSync } from "@/components/auth/SessionSync";
import { PaperTradingEngine } from "@/components/trading/PaperTradingEngine";
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: "#ffffff",
};

const title = "AlgoText | No-Code Algorithmic Trading"
const description = "Describe a trading strategy in plain language, see its exact rules, and test it on real market data."

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title,
  description,
  openGraph: { title, description, siteName: "AlgoText", type: "website" },
  twitter: { card: "summary", title, description },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "AlgoText"
  }
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-bg-base text-text-primary relative">
        <SessionSync />
        <PaperTradingEngine />
        <NoiseOverlay />
        <Providers>
          <Navbar />
          <PageTransition>
            {children}
          </PageTransition>
        </Providers>
      </body>
    </html>
  );
}
