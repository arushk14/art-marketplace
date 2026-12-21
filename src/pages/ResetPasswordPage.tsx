import { useState } from 'react';
import { Link, navigate } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { IconField } from '@/components/ui/IconField';
import { ArrowLeft, Lock } from 'lucide-react';

/** Reached from the emailed link, which has already signed the user in. */
export function ResetPasswordPage() {
  const { user, loading: authLoading, isArtist, updatePassword } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { error } = await updatePassword(password);
    setLoading(false);
    if (error) setError(error);
    else navigate(isArtist ? '/artist-dashboard' : '/dashboard', { replace: true });
  };

  return (
    <div className="container-content flex items-center justify-center py-16 lg:py-24">
      <div className="w-full max-w-md animate-fade-up">
        <Link to="/login" className="label-eyebrow mb-8 inline-flex items-center gap-1.5 transition-colors hover:text-clay-500">
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} />
          Back to sign in
        </Link>

        <h1 className="font-serif text-4xl font-light tracking-tightish text-ink">Choose a new password</h1>
        {!user && !authLoading ? (
          <p className="mt-6 font-sans text-sm text-ink-muted">
            Please open the link from your email, or{' '}
            <Link to="/forgot-password" className="font-medium text-clay-500 hover:text-clay-600">request a new one</Link>.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="mt-8 space-y-5">
            <IconField label="New password" icon={Lock} type="password" autoComplete="new-password" minLength={6} value={password} onChange={setPassword} placeholder="At least 6 characters" />
            {error && <p role="alert" className="rounded-lg bg-clay-50 px-4 py-3 font-sans text-sm text-clay-600">{error}</p>}
            <button type="submit" disabled={loading || authLoading} className="btn-accent w-full">{loading ? 'Saving…' : 'Save password'}</button>
          </form>
        )}
      </div>
    </div>
  );
}
