# verify-admin

JWT-verified Edge Function. It validates the current Supabase Auth user, compares the supplied key to `ADMIN_ACCESS_KEY` with a constant-time SHA-256 comparison, and uses the server-only service-role client to write `admin_members` and an audit event.

Required Edge Function environment is supplied by Supabase (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) plus the secret `ADMIN_ACCESS_KEY`. Never add these values to Vite/Vercel `VITE_` variables or commit them.
