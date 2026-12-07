import { BaseError, ContractFunctionRevertedError, formatUnits, UserRejectedRequestError } from "viem";

const t = (v: unknown) => (typeof v === "bigint" ? `${formatUnits(v, 6)} tUSD8` : "?");

/** The Pot contract's custom errors, in words. */
const potErrors: Record<string, (args: readonly unknown[]) => string> = {
  NotMember: () => "Only members of this pot can do that.",
  NotAgent: () => "Only the pot's agent can make automatic payments.",
  NotMemberOrAgent: () => "Only members or the pot's agent can propose.",
  BadConfig: (a) => `Invalid setting: ${String(a[0] ?? "")}.`,
  PotPaused: () => "The pot is paused. The group has to vote to unpause it.",
  PotClosed: () => "This pot is closed.",
  PotNotClosed: () => "Refunds open once the pot is closed.",
  PotEnded: () => "This pot has ended.",
  AgentExpired: () => "The agent's session has expired.",
  MerchantNotAllowed: () => "That merchant isn't on this pot's list.",
  OverPerTxCap: (a) => `Over the per-payment limit (${t(a[1])}).`,
  OverDailyCap: (a) => `Over today's agent budget (${t(a[1])} left).`,
  PaymentIdUsed: () => "This request was already paid.",
  ZeroAmount: () => "The amount must be more than zero.",
  ZeroAddress: () => "An address is missing.",
  MemoTooLong: () => "The note is too long (max 140 characters).",
  AgentCanOnlyProposePayments: () => "The agent can only propose payments, never rule changes.",
  NoSuchProposal: () => "That proposal doesn't exist.",
  ProposalNotOpen: () => "That proposal is no longer open.",
  AlreadyApproved: () => "You already approved this proposal.",
  NotProposer: () => "Only the member who proposed it can cancel it.",
  InsufficientBalance: (a) => `The pot doesn't hold enough (${t(a[1])}).`,
  NothingToRefund: () => "Nothing to refund for you.",
};

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && name in potErrors) return potErrors[name]!(revert.data?.args ?? []);
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this deposit. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet.";
      if (/allowance/i.test(reason)) return "The approval is lower than the deposit. Approve again.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas. Get some from the faucet, or use a gasless deposit.";
    return error.shortMessage;
  }
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
