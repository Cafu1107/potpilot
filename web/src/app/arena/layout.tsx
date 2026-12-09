import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Live arena",
  description: "Watch a PotPilot group pot spend, vote and stop three attacks on Aevum testnet. Real transactions, no wallet needed.",
};

export default function ArenaLayout({ children }: { children: ReactNode }) {
  return children;
}
