# verify-admin

This Edge Function is key-gated and intentionally deployed with JWT verification disabled: administrators do not need a customer account or Supabase Auth session. The administrator key is checked server-side in constant time only during sign-in; a successful check returns a signed 15-minute Admin session token. The browser keeps that token in memory only and sends it with subsequent data reads and allowlisted administrative RPCs. The function validates the token on every privileged request, never grants `admin_members` membership, and does not persist the key or token in browser storage.

Privileged database work uses the server-only Supabase service-role client. The RPC allowlist is maintained in `index.ts`; do not expose general RPC execution.

Failed key attempts are throttled in the database: five failures per IP bucket within a 15-minute window trigger a 15-minute cooldown. The function accepts only the Cloudflare `cf-connecting-ip` address supplied by the trusted Supabase edge and fails closed when it is missing or malformed; it ignores caller-controlled `X-Forwarded-For` and `X-Real-IP` values. The function HMACs the trusted address with the server-only Supabase service-role key; the database stores only the HMAC, never the raw address or supplied key. The attempt table and RPC are inaccessible to `anon` and `authenticated` roles. If the limiter is unavailable, verification fails closed.

Required Edge Function secrets are `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `ADMIN_ACCESS_KEY`. Never add these values to Vite/Vercel `VITE_` variables or commit them.
