"use client";

import { useState } from "react";
import type { Hash } from "viem";
import { usePublicClient } from "wagmi";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";

export type TxState = { status: "idle" } | { status: "busy"; label: string } | { status: "done"; label: string; hash?: Hash } | { status: "error"; error: string };

/**
 * Runs one wallet action (or a short chain of them) and waits for each receipt, so the UI can say
 * "Waiting for your wallet…", then "Confirming…", then what happened, in plain words.
 */
export function useTx() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });
  const [state, setState] = useState<TxState>({ status: "idle" });

  async function run(steps: { label: string; send: () => Promise<Hash> }[], doneLabel: string, after?: () => void) {
    let last: Hash | undefined;
    try {
      for (const s of steps) {
        setState({ status: "busy", label: `${s.label}: confirm in your wallet…` });
        const hash = await s.send();
        setState({ status: "busy", label: `${s.label}: confirming on ${net.label}…` });
        const receipt = await client!.waitForTransactionReceipt({ hash, pollingInterval: 1500 });
        if (receipt.status !== "success") throw new Error(`${s.label} failed on-chain.`);
        last = hash;
      }
      setState({ status: "done", label: doneLabel, hash: last });
      after?.();
      return true;
    } catch (e) {
      console.error("[tx]", e);
      setState({ status: "error", error: explain(e) });
      return false;
    }
  }

  return { state, setState, run, busy: state.status === "busy" };
}
