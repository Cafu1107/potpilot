#!/usr/bin/env node
// Fails if any contract compiled from contracts/src uses an opcode Aevum (Shanghai EVM) doesn't have.
// Usage: node tools/check-shanghai.mjs [contracts/out]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CANCUN_ONLY = { 0x49: "BLOBHASH", 0x4a: "BLOBBASEFEE", 0x5c: "TLOAD", 0x5d: "TSTORE", 0x5e: "MCOPY" };
const outDir = process.argv[2] ?? "contracts/out";

function* artifacts(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* artifacts(p);
    else if (name.endsWith(".json")) yield p;
  }
}

// solc's CBOR metadata blob starts with a map holding "ipfs" (a2/a3 64 'ipfs') and ends with
// "solc" + a 3-byte version, followed by the blob's 2-byte length.
const IPFS = Buffer.from("6469706673", "hex");
const SOLC = Buffer.from("64736f6c6343", "hex");

/** Byte ranges [start, end) of every metadata blob, including those of contracts embedded with `new`. */
function metadataRanges(code) {
  const ranges = [];
  for (let i = code.indexOf(IPFS); i !== -1; i = code.indexOf(IPFS, i + 1)) {
    const start = i - 1;
    if (start < 0 || (code[start] !== 0xa2 && code[start] !== 0xa3)) continue;
    const solc = code.indexOf(SOLC, i);
    if (solc === -1) continue;
    const lenAt = solc + SOLC.length + 3;
    if (lenAt + 2 > code.length || code.readUInt16BE(lenAt) !== lenAt - start) continue;
    ranges.push([start, lenAt + 2]);
  }
  return ranges;
}

// Walk real instructions, skipping PUSH data and every CBOR metadata blob. A factory carries the
// creation code of the contracts it deploys, metadata included, so those blobs sit mid-bytecode.
function findBad(hex) {
  const code = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (code.length === 0) return [];
  const skip = metadataRanges(code);
  const bad = [];
  for (let i = 0; i < code.length; i++) {
    const r = skip.find(([a, b]) => i >= a && i < b);
    if (r) {
      i = r[1] - 1;
      continue;
    }
    const op = code[i];
    if (CANCUN_ONLY[op]) bad.push(`${CANCUN_ONLY[op]} at byte ${i}`);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
  }
  return bad;
}

let checked = 0;
let failed = 0;
for (const file of artifacts(outDir)) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const source = Object.keys(a.metadata?.settings?.compilationTarget ?? {})[0] ?? "";
  if (!source.startsWith("src/")) continue; // only our contracts, not forge-std/test helpers
  for (const [kind, hex] of [["runtime", a.deployedBytecode?.object], ["creation", a.bytecode?.object]]) {
    if (!hex || hex === "0x") continue;
    checked++;
    const bad = findBad(hex);
    if (bad.length) {
      failed++;
      console.error(`✗ ${source} (${kind}): ${bad.join(", ")}`);
    }
  }
}
if (checked === 0) {
  console.error(`No artifacts from src/ found in ${outDir}. Run \`forge build\` first.`);
  process.exit(1);
}
if (failed) {
  console.error("\nThese opcodes don't exist on Aevum. Set evm_version = \"shanghai\" in foundry.toml.");
  process.exit(1);
}
console.log(`✓ ${checked} bytecode blobs checked: Shanghai-safe.`);
