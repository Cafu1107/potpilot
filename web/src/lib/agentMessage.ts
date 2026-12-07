import { keccak256, toHex, type Address, type Hex } from "viem";

/**
 * The text a member signs to ask the agent for something. The server only acts on requests signed
 * by a member of that exact pot, on that exact chain, made in the last few minutes.
 *
 * The payment id the agent sends on-chain is derived from the signed request, so the same request
 * can be retried any number of times and still pays at most once (the contract rejects a reused id).
 */
export interface AgentRequest {
  pot: Address;
  chainId: number;
  text: string;
  /** Unix seconds when the member signed. */
  issuedAt: number;
}

export const MAX_REQUEST_CHARS = 280;
export const REQUEST_TTL_SECONDS = 300;

export function agentRequestMessage(r: AgentRequest): string {
  return [
    "PotPilot request",
    `Pot: ${r.pot}`,
    `Chain: ${r.chainId}`,
    `Issued: ${r.issuedAt}`,
    "Request:",
    r.text,
  ].join("\n");
}

/**
 * Derived from what was signed and who signed it, not from the signature bytes: an ECDSA signature
 * can be rewritten into a second valid one (high-s), which would otherwise give a second id.
 */
export function paymentIdFor(r: AgentRequest, signer: Address): Hex {
  return keccak256(toHex(`potpilot:${signer.toLowerCase()}:${agentRequestMessage(r)}`));
}
