import { getAddress, keccak256, toHex, type Address } from "viem";

/**
 * A small public directory of merchants, so people (and the agent) can say "museum" instead of
 * pasting an address. The contract never sees these names: it only knows addresses. A pot can also
 * allow any address that is not in this list; the app then shows it as a short address.
 *
 * On testnet these are demo receivers. Replace them with real merchant addresses in your deployment.
 * City Museum and Napoli Pizza are wallets this app controls: the live arena (/arena) pays them and then
 * sweeps the test money back to its bots, so the arena can run again and again on a few tUSD8.
 */
export interface Merchant {
  address: Address;
  name: string;
  /** Words people use for this merchant. The rule-based parser matches on these. */
  aliases: string[];
  category: string;
}

const demo = (name: string): Address => getAddress(`0x${keccak256(toHex(`potpilot-demo-merchant:${name}`)).slice(-40)}`);

export const directory: Merchant[] = [
  { name: "City Museum", aliases: ["museum", "müze", "muze", "tickets", "bilet"], category: "Tickets", address: "0x46F4d368B21CA8d3Be35A9D525A71D62830ED2be" },
  { name: "Napoli Pizza", aliases: ["pizza", "napoli", "dinner", "yemek", "food"], category: "Food", address: "0xe50D6622801069762fAFb915f0dBC76f89dE628c" },
  { name: "Metro Card", aliases: ["metro", "bus", "transit", "ulaşım", "ulasim", "otobüs", "otobus"], category: "Transport", address: demo("metro-card") },
  { name: "Cloud Hosting", aliases: ["hosting", "server", "cloud", "sunucu", "domain"], category: "Software", address: demo("cloud-hosting") },
  { name: "Book Corner", aliases: ["book", "books", "kitap", "kırtasiye", "kirtasiye"], category: "Books", address: demo("book-corner") },
  { name: "Club Kit Shop", aliases: ["jersey", "kit", "forma", "ball", "top", "equipment", "malzeme"], category: "Sports", address: demo("club-kit-shop") },
];

export function merchantName(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const a = address.toLowerCase();
  return directory.find((m) => m.address.toLowerCase() === a)?.name;
}
