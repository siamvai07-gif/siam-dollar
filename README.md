# SIAM DOLLAR

A premium, mobile-first USD wallet interface built with React, Vite, TypeScript and Supabase. The production schema, policies and server-side business functions live in `supabase/migrations`; the admin-key verification Edge Function lives in `supabase/functions/verify-admin`.

## Local development

```bash
npm install
cp .env.example .env.local
# Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local
npm run dev
```

`npm run build` runs the TypeScript project build and creates the Vite production bundle in `dist/`.

## Supabase setup

The application uses the existing Supabase project. Apply migrations in `supabase/migrations` in filename order and deploy `verify-admin` with JWT verification disabled; the function validates the admin key during sign-in and a signed short-lived token on subsequent privileged requests. Set `ADMIN_ACCESS_KEY` in Supabase's server-side secret manager. Do not put that key, a service-role key, or database credentials in client code or Vercel `VITE_` variables.

Vercel only needs the public project URL and publishable client key:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Customer accounts continue to use Supabase email/password sign-in. The public customer UI has no admin login option or link; administrators must open `/admin` directly and enter only the server-verified key. No customer account or email/password is required. The key is sent only during sign-in; the function returns a signed 15-minute token held in memory for subsequent admin reads and actions. The customer wallet remains on `siam-dollar.vercel.app`; `/admin` is served from a dedicated generated static entry, with the SPA rewrite retained as a fallback.

## Financial and integration boundaries

- A bKash/Nagad request is not a payment confirmation. Requests remain pending and do not affect a wallet until an administrator reviews them.
- New projects start with the exchange rate unset and both receiving rails disabled. An administrator must configure a verified receiving account and rate before accepting deposits; no payment number or market quote is invented by the app.
- Every wallet credit and referral reward is an atomic, idempotent database transaction recorded in an append-only ledger. Customer roles cannot update wallet balances or ledger records.
- Card applications are recorded for issuer review. No card number or CVV is generated or stored, and freeze/spend controls are intentionally unavailable until a real issuing partner provides a supported control API.
- The app is an operational wallet foundation, not a bank, custodian, payment processor, or card issuer. A regulated payment/issuing partner and the appropriate compliance review are required before live financial operations.

## Security model

- Customer operations use Supabase Auth sessions and row-level security.
- The admin key is compared server-side in constant time by `verify-admin`; failed attempts are rate-limited, and the key is never bundled or persisted in browser storage.
- Admin reads and allowlisted actions run through the Edge Function's server-only service-role client; the signed 15-minute Admin token is required on each request after key-only sign-in.
- `SECURITY DEFINER` RPCs retain a locked `search_path`, input validation, idempotency keys, transaction-level wallet updates and audit events.
- Read-only wallet balances for authenticated users; financial changes are ledger-backed.
- No service-role secret in the frontend bundle.
