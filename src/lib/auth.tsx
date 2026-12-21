import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { emailLink, supabase } from '@/lib/supabase';
import { fetchProfile } from '@/lib/data';
import { cartStore } from '@/lib/cart';
import { clearCheckoutQueue } from '@/lib/checkoutQueue';
import { navigate } from '@/lib/router';
import type { Profile } from '@/lib/types';

interface AuthContextValue {
  user: User | null;
  profile: Profile | null;
  /** True for anyone who signed up to sell, even before their artist profile exists. */
  isArtist: boolean;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string, displayName: string, role: 'buyer' | 'artist') => Promise<{ error: string | null; needsConfirmation: boolean }>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (password: string) => Promise<{ error: string | null }>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);

  useEffect(() => {
    // Fires once with the stored session, then on every change.
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const next = session?.user ?? null;
      // Supabase sends a new user object on every tab focus and token refresh.
      // Keep the old one, or pages would reload and discard unsaved forms.
      setUser((current) => (current && next && current.id === next.id && current.updated_at === next.updated_at ? current : next));
      setSessionLoaded(true);

      if (event === 'INITIAL_SESSION') {
        if (emailLink.failed || (emailLink.isPasswordReset && !session)) navigate('/forgot-password?expired=1', { replace: true });
        else if (emailLink.isPasswordReset) navigate('/reset-password', { replace: true });
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = user?.id;
  const refreshProfile = useCallback(async () => {
    if (!userId) return;
    try {
      setProfile(await fetchProfile(userId));
    } catch (err) {
      console.error('Failed to load profile', err);
    }
  }, [userId]);

  useEffect(() => {
    setProfile(null);
    setProfileLoaded(false);
    if (!userId) return;
    let active = true;
    refreshProfile().finally(() => { if (active) setProfileLoaded(true); });
    return () => { active = false; };
  }, [userId, refreshProfile]);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error?.message ?? null };
  };

  const signUp = async (email: string, password: string, displayName: string, role: 'buyer' | 'artist') => {
    // The `handle_new_user` trigger creates the profile row (with display_name)
    // as part of this signUp call. `role` here is only a hint for where to send
    // the user — profiles.role is locked down against direct client writes and
    // can only be changed via the `set_user_role` RPC, which artist profile
    // creation calls once the user actually sets up their artist profile.
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName, role }, emailRedirectTo: `${window.location.origin}/` },
    });
    return { error: error?.message ?? null, needsConfirmation: !error && !data.session };
  };

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    // Still sign out of this browser when the server can't be reached.
    if (error) await supabase.auth.signOut({ scope: 'local' });
    cartStore.clear();
    clearCheckoutQueue();
  };

  const requestPasswordReset = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/` });
    return { error: error?.message ?? null };
  };

  const updatePassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password });
    return { error: error?.message ?? null };
  };

  const value: AuthContextValue = {
    user,
    profile,
    isArtist: profile?.role === 'artist' || user?.user_metadata?.role === 'artist',
    loading: !sessionLoaded || (user !== null && !profileLoaded),
    signIn,
    signUp,
    signOut,
    requestPasswordReset,
    updatePassword,
    refreshProfile,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
