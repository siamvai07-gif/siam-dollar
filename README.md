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

The application uses its own Supabase project. Apply the SQL migration in `supabase/migrations/20261128165456_siam_dollar_core.sql`, deploy `verify-admin`, and set the Edge Function secret `ADMIN_ACCESS_KEY` in Supabase's secret manager. Do not put the admin key, a service-role key, or database credentials in client code or Vercel `VITE_` variables.

Vercel only needs the public project URL and publishable client key:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Sign in to the existing account with email and password. Existing administrators are recognized from the protected membership table and do not need to re-enter the activation key. The key is requested only when an authenticated account needs first-time admin activation; the Edge Function validates it server-side and grants membership. Do not store it in browser storage or client environment variables.

The admin-only interface is selected on the exact host `admin.siam-dollar.vercel.app`; the customer wallet remains on `siam-dollar.vercel.app`. Attach the admin hostname to the existing `siam-dollar` Vercel project before announcing or using it. This host change does not require a second project or a database migration. Domain assignment and DNS/TLS readiness must be confirmed in Vercel; the application code alone cannot claim or activate the hostname.

## Financial and integration boundaries

- A bKash/Nagad request is not a payment confirmation. Requests remain pending and do not affect a wallet until an administrator reviews them.
- New projects start with the exchange rate unset and both receiving rails disabled. An administrator must configure a verified receiving account and rate before accepting deposits; no payment number or market quote is invented by the app.
- Every wallet credit and referral reward is an atomic, idempotent database transaction recorded in an append-only ledger. Customer roles cannot update wallet balances or ledger records.
- Card applications are recorded for issuer review. No card number or CVV is generated or stored, and freeze/spend controls are intentionally unavailable until a real issuing partner provides a supported control API.
- The app is an operational wallet foundation, not a bank, custodian, payment processor, or card issuer. A regulated payment/issuing partner and the appropriate compliance review are required before live financial operations.

## Security model

- Supabase Auth sessions; row-level security on all application tables.
- Server-only master-key verification with constant-time comparison in a JWT-verified Edge Function.
- `SECURITY DEFINER` RPCs with a locked `search_path`, input validation, account-state checks, idempotency keys, transaction-level wallet updates and audit events.
- Read-only wallet balances for authenticated users; financial changes are ledger-backed.
- No service-role secret in the frontend bundle.
