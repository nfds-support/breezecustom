#!/usr/bin/env node
// Write and Ed25519-sign a schemaVersion 1 release-artifact-manifest.json
// for an nfds-support/breezecustom self-host release.

import { createHash, createPrivateKey, sign } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const UNSIGNED_WINDOWS = new Set([
  "breeze-agent.msi",
  "breeze-agent-windows-amd64.exe",
  "breeze-backup-windows-amd64.exe",
  "breeze-watchdog-windows-amd64.exe",
  "breeze-user-helper-windows-amd64.exe",
]);

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error(`missing ${name}`);
  }
  return process.argv[index + 1];
}

function platformTrust(name) {
  if (UNSIGNED_WINDOWS.has(name)) return "none";
  if (/\.(exe|msi)$/i.test(name)) return "authenticode";
  return null;
}

const assetsDir = arg("--assets");
const repository = arg("--repository");
const release = arg("--release");
const sourceCommit = arg("--source-commit");
const privateKeyPem = process.env.RELEASE_MANIFEST_ED25519_PRIVATE_KEY;
if (!privateKeyPem) {
  throw new Error("RELEASE_MANIFEST_ED25519_PRIVATE_KEY is required");
}

const names = readdirSync(assetsDir)
  .filter((name) => statSync(join(assetsDir, name)).isFile())
  .filter((name) => name !== "release-artifact-manifest.json" && !name.endsWith(".ed25519"))
  .sort();

if (names.length === 0) {
  throw new Error(`no release assets in ${assetsDir}`);
}

const assets = names.map((name) => {
  const bytes = readFileSync(join(assetsDir, name));
  const trust = platformTrust(name);
  const asset = {
    name: basename(name),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
  if (trust) asset.platformTrust = trust;
  if (UNSIGNED_WINDOWS.has(name)) asset.edition = "self-host";
  return asset;
});

const manifest = {
  schemaVersion: 1,
  repository,
  release,
  sourceCommit,
  assets,
};
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
const signature = sign(null, manifestBytes, createPrivateKey(privateKeyPem));

writeFileSync(join(assetsDir, "release-artifact-manifest.json"), manifestBytes);
writeFileSync(
  join(assetsDir, "release-artifact-manifest.json.ed25519"),
  `${signature.toString("base64")}\n`,
);

const publicKey = process.env.RELEASE_MANIFEST_ED25519_PUBLIC_KEY;
if (publicKey) {
  console.log(`manifest signed for ${repository} ${release}`);
  console.log(`public key: ${publicKey}`);
}
