# verify-admin

JWT-verified Edge Function. It validates the current Supabase Auth user and requires an active profile before checking the administrator key. The key comparison is constant-time; successful verification grants `admin_members` membership and writes an audit event.

Failed key attempts are throttled in the database: five failures per account/IP bucket within a 15-minute window trigger a 15-minute cooldown. The function HMACs the client IP with the server-only Supabase service-role key; the database stores only the HMAC, never the raw address or supplied key. The attempt table and RPC are inaccessible to `anon` and `authenticated` roles. If the limiter is unavailable, verification fails closed.

Required Edge Function environment is supplied by Supabase (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) plus the secret `ADMIN_ACCESS_KEY`. Never add these values to Vite/Vercel `VITE_` variables or commit them.
