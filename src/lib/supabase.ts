import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

// Links in Supabase emails return here with their result in the URL hash. Read
// it before the client below consumes and clears it.
const redirectParams = new URLSearchParams(window.location.hash.slice(1));
export const emailLink = {
  isPasswordReset: redirectParams.get('type') === 'recovery',
  failed: redirectParams.has('error_description'),
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
