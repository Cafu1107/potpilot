"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useReadContract } from "wagmi";
import { potFactoryAbi } from "@/lib/abi";
import { useNetwork } from "@/lib/network";

/** The pot token: read from PotFactory.token() (MockUSD8 on a bare local chain), otherwise tUSD8. */
export function useToken() {
  const { net } = useNetwork();
  const fromFactory = useReadContract({
    address: net.factory,
    abi: potFactoryAbi,
    functionName: "token",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.factory) },
  });
  const address: Address | undefined = fromFactory.data ?? (net.key === "local" ? undefined : TUSD8_ADDRESS);
  return { address, decimals: 6, symbol: "tUSD8", isLoading: fromFactory.isLoading };
}

export function useTokenBalance(owner: Address | undefined) {
  const { net } = useNetwork();
  const token = useToken();
  return useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: owner ? [owner] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(owner && token.address), refetchInterval: 8000 },
  });
}
