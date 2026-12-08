import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { repoUrl } from "@/lib/env";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Providers } from "./providers";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "PotPilot · a group wallet with an AI agent that can't break the rules", template: "%s · PotPilot" },
  description: "Pool stablecoins with friends. An AI agent pays inside the limits the group sets on-chain; anything bigger goes to a vote.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body>
        <Providers>
          <Header />
          {children}
          <footer className="footer">
            <div className="shell">
              <span>PotPilot, built for the QDay Aevum Builder Challenge on Aevum testnet.</span>
              <a href={repoUrl} target="_blank" rel="noreferrer">
                Source on GitHub
              </a>
            </div>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
