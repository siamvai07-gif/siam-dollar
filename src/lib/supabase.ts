import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(supabaseUrl && publishableKey);

// A harmless sentinel keeps the auth screen renderable on an unconfigured local checkout.
// Production values are injected through Vercel and are never service-role credentials.
export const supabase = createClient(
  supabaseUrl || 'https://not-configured.supabase.co',
  publishableKey || 'not-configured',
  {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: true,
      persistSession: true,
    },
  },
);

export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.') {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message.replace(/^FunctionsHttpError:\s*/i, '').replace(/^Error:\s*/i, '');
  }
  return fallback;
}
