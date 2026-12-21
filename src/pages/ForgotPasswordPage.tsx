import { useState } from 'react';
import { Link } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { IconField } from '@/components/ui/IconField';
import { ArrowLeft, Mail } from 'lucide-react';

export function ForgotPasswordPage({ expired }: { expired: boolean }) {
  const { requestPasswordReset } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(expired ? 'That link is invalid or has expired. Please request a new one.' : null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { error } = await requestPasswordReset(email);
    setLoading(false);
    if (error) setError(error);
    else setSent(true);
  };

  return (
    <div className="container-content flex items-center justify-center py-16 lg:py-24">
      <div className="w-full max-w-md animate-fade-up">
        <Link to="/login" className="label-eyebrow mb-8 inline-flex items-center gap-1.5 transition-colors hover:text-clay-500">
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} />
          Back to sign in
        </Link>

        <h1 className="font-serif text-4xl font-light tracking-tightish text-ink">Reset your password</h1>
        {sent ? (
          <p className="mt-6 rounded-lg bg-sage-50 px-4 py-3 font-sans text-sm text-sage-600">
            If an account exists for {email}, we've sent it a link to choose a new password.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="mt-8 space-y-5">
            <IconField label="Email" icon={Mail} type="email" autoComplete="email" value={email} onChange={setEmail} placeholder="you@example.com" />
            {error && <p role="alert" className="rounded-lg bg-clay-50 px-4 py-3 font-sans text-sm text-clay-600">{error}</p>}
            <button type="submit" disabled={loading} className="btn-accent w-full">{loading ? 'Sending…' : 'Send reset link'}</button>
          </form>
        )}
      </div>
    </div>
  );
}
