"use client";

import { Check, Copy, ShareNetwork, X } from "@phosphor-icons/react";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { short } from "@/lib/format";

/** Shares a link to the pot: the phone's share sheet when there is one (WhatsApp, Messages…), otherwise the clipboard. */
export function InviteButton({ pot, name }: { pot: Address; name: string }) {
  const [copied, setCopied] = useState(false);
  async function invite() {
    const url = `${window.location.origin}/pot/${pot}?invite=1`;
    const text = `Join our pot "${name}" on PotPilot. Open the link and connect your wallet.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `PotPilot: ${name}`, text, url });
        return;
      } catch {
        // cancelled or blocked: fall back to copying
      }
    }
    await navigator.clipboard.writeText(`${text}\n${url}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  }
  return (
    <button type="button" className="btn small secondary" onClick={() => void invite()}>
      {copied ? <Check size={16} weight="bold" /> : <ShareNetwork size={16} weight="bold" />}
      {copied ? "Link copied" : "Invite"}
    </button>
  );
}

/** Shown when someone opens an invite link (?invite=1). */
export function InviteWelcome({ name, me, isMember }: { name: string; me?: Address; isMember: boolean }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setOpen(new URLSearchParams(window.location.search).get("invite") === "1");
  }, []);
  if (!open) return null;

  return (
    <section className="invite-card" role="status">
      <button type="button" className="icon-btn invite-close" aria-label="Close" onClick={() => setOpen(false)}>
        <X size={14} weight="bold" />
      </button>
      {!me ? (
        <>
          <h2>You&apos;re invited to {name}</h2>
          <p>Connect your wallet to see your share, add money and ask the agent.</p>
          <ConnectButton label="Connect wallet" />
        </>
      ) : isMember ? (
        <>
          <h2>Welcome to {name}</h2>
          <p>You&apos;re a member. Add money below, then ask the agent for payments in plain words.</p>
        </>
      ) : (
        <>
          <h2>This wallet isn&apos;t in {name} yet</h2>
          <p>
            Members are fixed when a pot is created, so nobody can slip in later. Send your address to the person who invited you and they can
            start a pot that includes you.
          </p>
          <button
            type="button"
            className="btn small secondary"
            onClick={() => {
              void navigator.clipboard.writeText(me);
              setCopied(true);
              setTimeout(() => setCopied(false), 2200);
            }}
          >
            {copied ? <Check size={16} weight="bold" /> : <Copy size={16} weight="bold" />}
            {copied ? "Copied" : `Copy my address ${short(me)}`}
          </button>
        </>
      )}
    </section>
  );
}
