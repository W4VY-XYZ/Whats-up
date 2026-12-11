import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const PUBLIC_SUPABASE_URL = 'https://vweyifkuwegyfnycyclh.supabase.co';
const PUBLIC_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_Xfe9LDFQNic6Xm_0enRXCw_wY2UdOUn';

/**
 * Create a Supabase client authenticated via Clerk's Third-Party Auth JWT callback.
 */
export function createClerkSupabaseClient(
  getToken: () => Promise<string | null>,
): SupabaseClient {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim() || PUBLIC_SUPABASE_URL;
  const publishableKey =
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !publishableKey) {
    throw new Error(
      'Missing Supabase configuration: VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set.',
    );
  }

  return createClient(url, publishableKey, {
    accessToken: async () => (await getToken()) ?? null,
  });
}
