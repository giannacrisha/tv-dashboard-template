// Authenticator-app (TOTP, RFC 6238) login with a signed session cookie.
// Secrets: TOTP_SECRET (base32) makes the codes. SESSION_SECRET, if set, signs the
// cookie instead, so changing it signs every device out without touching your authenticator.

import { DurableObject } from "cloudflare:workers";

const COOKIE = "tvd";
const SESSION_SECONDS = 365 * 24 * 3600;
// Each try is a 3-in-a-million guess (three 30-second codes are accepted for clock
// drift), so these caps hold an attacker to about 2% odds per year.
const MAX_TRIES_PER_HOUR = 5;
const MAX_TRIES_PER_DAY = 20;
const enc = new TextEncoder();

function base32(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0;
  const out = [];
  for (const c of s.replace(/[=\s]/g, "").toUpperCase()) {
    val = (val << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

async function hmac(key, data, hash) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

async function totp(secret, step) {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(step));
  const h = await hmac(base32(secret), msg, "SHA-1");
  const o = h[19] & 15;
  const n = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6;
  return String(n).padStart(6, "0");
}

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function sign(env, exp) {
  const key = env.SESSION_SECRET ? enc.encode(env.SESSION_SECRET) : base32(env.TOTP_SECRET);
  return hex(await hmac(key, enc.encode(`session:${exp}`), "SHA-256"));
}

export async function isAuthed(request, env) {
  const m = (request.headers.get("Cookie") || "").match(/(?:^|;\s*)tvd=(\d+)\.([0-9a-f]{64})/);
  if (!m || Number(m[1]) < Date.now() / 1000) return false;
  const expected = await sign(env, m[1]);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= expected.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

const page = (msg = "", status = 200) => new Response(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#ddd;font:16px system-ui,sans-serif}
form{display:grid;gap:12px;text-align:center}input{font:28px ui-monospace,monospace;letter-spacing:.3em;width:7.5em;text-align:center;
padding:10px;border-radius:10px;border:1px solid #444;background:#1b1b1b;color:#fff}button{font:inherit;padding:10px;border-radius:10px;border:0;background:#ddd;color:#111}
p{margin:0;color:#e88;min-height:1.2em}
.make{position:fixed;left:0;right:0;bottom:0;padding:14px 20px;background:#1b1b1b;border-top:1px solid #333;text-align:center;color:#bbb}
.make a{color:#fff;font-weight:600;text-underline-offset:3px}</style></head><body><form method="post">
<label for="c">Authenticator code</label><input id="c" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" autofocus required>
<button>Sign in</button><p>${msg}</p></form>
<aside class="make">This dashboard is private. Want one for your own TV? <a href="https://github.com/giannacrisha/tv-dashboard-template">Make your own, free</a></aside></body></html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

// One instance counts every sign-in try. A Durable Object runs one call at a time
// with consistent storage, so parallel guesses can't slip past the count.
export class LoginGuard extends DurableObject {
  async attempt(code) {
    const kv = this.ctx.storage.kv, now = Date.now();
    // Keys renamed from h:/d: once (Dec 12, 2026) to clear a lockout; the loop below drops the old ones.
    const hour = `hr:${Math.floor(now / 3600e3)}`, day = `dy:${Math.floor(now / 864e5)}`;
    const h = kv.get(hour) || 0, d = kv.get(day) || 0;
    if (h >= MAX_TRIES_PER_HOUR || d >= MAX_TRIES_PER_DAY) return "locked";
    // Count the try before the first await, so a second call can't read the old count.
    kv.put(hour, h + 1);
    kv.put(day, d + 1);
    for (const [k] of kv.list({ limit: 50 })) if (k !== hour && k !== day && k !== "used") kv.delete(k);

    const step = Math.floor(now / 30e3), used = kv.get("used") || 0;
    for (const s of [step - 1, step, step + 1]) {
      if (s > used && (await totp(this.env.TOTP_SECRET, s)) === code) {
        kv.put("used", s); // each code works once
        kv.delete(hour); // a right code clears the count, so your own typos don't add up
        kv.delete(day);
        return "ok";
      }
    }
    return "wrong";
  }
}

// After sign-in, back to the page that asked for it (same site only), so ?view=desktop survives.
const nextOf = (request) => {
  const n = new URL(request.url).searchParams.get("next") || "/";
  return /^\/(?![/\\])[\w\-./?=&%]*$/.test(n) ? n : "/";
};

export async function login(request, env) {
  if (request.method !== "POST") {
    // Already signed in (say, a Dock web app saved with /login as its start page): skip the form.
    if (await isAuthed(request, env)) return new Response(null, { status: 303, headers: { Location: nextOf(request), "Cache-Control": "no-store" } });
    return page();
  }
  const code = String((await request.formData()).get("code") || "").trim();
  const result = /^\d{6}$/.test(code) ? await env.GUARD.get(env.GUARD.idFromName("login")).attempt(code) : "wrong";
  if (result === "locked") return page("Too many tries. Try again later.", 429);
  if (result !== "ok") return page("Wrong code.", 401);
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  return new Response(null, {
    status: 303,
    headers: {
      Location: nextOf(request),
      "Set-Cookie": `${COOKIE}=${exp}.${await sign(env, exp)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

export const logout = () => new Response(null, {
  status: 303,
  headers: { Location: "/login", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
});
