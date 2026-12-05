#!/usr/bin/env node
// Makes the VAPID key pair for log nudges (src/push.js): the public key goes into
// wrangler.toml as VAPID_PUBLIC_KEY, the private key straight into a Cloudflare secret.
// Neither is printed. Run it once with `npm run push-keys`; running it again replaces
// both, and every phone has to turn nudges on again.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pub = publicKey.export({ format: "jwk" }), priv = privateKey.export({ format: "jwk" });
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]).toString("base64url");

const put = spawnSync("npx", ["wrangler", "secret", "put", "VAPID_PRIVATE_KEY"], { input: priv.d, encoding: "utf8" });
if (put.status !== 0) { console.error(put.stdout + put.stderr); process.exit(1); }

let toml = readFileSync("wrangler.toml", "utf8");
const line = `VAPID_PUBLIC_KEY = "${raw}"`;
toml = /^VAPID_PUBLIC_KEY = .*$/m.test(toml) ? toml.replace(/^VAPID_PUBLIC_KEY = .*$/m, line) : toml.replace(/^\[vars\]$/m, `[vars]\n${line}`);
writeFileSync("wrangler.toml", toml);
console.log("Saved VAPID_PRIVATE_KEY as a secret and VAPID_PUBLIC_KEY in wrangler.toml. Deploy to use them.");
