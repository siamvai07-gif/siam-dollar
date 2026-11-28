# verify-admin

This Edge Function is key-gated and intentionally deployed with JWT verification disabled: administrators do not need a customer account or Supabase Auth session. Every request must include the administrator key, which is compared server-side in constant time. The function does not grant `admin_members` membership or persist the key in the browser.

The key is rechecked for every data read and allowlisted administrative RPC. Privileged database work uses the server-only Supabase service-role client. The allowlist is maintained in `index.ts`; do not expose general RPC execution.

Failed key attempts are throttled in the database: five failures per IP bucket within a 15-minute window trigger a 15-minute cooldown. The function HMACs the client IP with the server-only Supabase service-role key; the database stores only the HMAC, never the raw address or supplied key. The attempt table and RPC are inaccessible to `anon` and `authenticated` roles. If the limiter is unavailable, verification fails closed.

Required Edge Function secrets are `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `ADMIN_ACCESS_KEY`. Never add these values to Vite/Vercel `VITE_` variables or commit them.
