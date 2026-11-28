-- A failed deposit request may reuse a payment reference after it is rejected.
-- Pending and approved requests remain unique per payment rail and transaction ID.
drop index if exists public.deposit_requests_unique_payment_ref;

create unique index deposit_requests_unique_payment_ref
  on public.deposit_requests (method_code, lower(transaction_ref))
  where status <> 'rejected';
