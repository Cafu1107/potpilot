import type { Address } from "viem";

/** A deterministic two-tone avatar from the address bytes, so the same wallet always looks the same. */
export function Avatar({ address, size = 28 }: { address: Address; size?: number }) {
  const h1 = parseInt(address.slice(2, 6), 16) % 360;
  const h2 = (h1 + 40 + (parseInt(address.slice(6, 8), 16) % 120)) % 360;
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${h1} 70% 58%), hsl(${h2} 65% 42%))` }}
    />
  );
}
