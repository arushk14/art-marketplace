import { useSyncExternalStore } from 'react';
import { CATEGORIES, type ArtCategory } from '@/lib/types';

export { Link } from '@/components/ui/Link';

export type Route =
  | { name: 'home' }
  | { name: 'shop'; category?: ArtCategory }
  | { name: 'artists' }
  | { name: 'artwork'; slug: string }
  | { name: 'artist'; slug: string }
  | { name: 'cart' }
  | { name: 'checkout' }
  | { name: 'login'; next?: string }
  | { name: 'signup'; next?: string }
  | { name: 'forgot-password'; expired: boolean }
  | { name: 'reset-password' }
  | { name: 'email-link' }
  | { name: 'dashboard' }
  | { name: 'artist-dashboard' }
  | { name: 'artist-edit-artwork'; slug: string }
  | { name: 'artist-upload' }
  | { name: 'artist-profile-edit' }
  | { name: 'payment-success'; purchaseId?: string; sessionId?: string }
  | { name: 'payment-cancelled'; artworkId: string }
  | { name: 'not-found' };

export function parseHash(hash: string): Route {
  const clean = hash.replace(/^#/, '').replace(/^\//, '');
  // Returning from a Supabase email; AuthProvider redirects once it's processed.
  if (/^(access_token|error)=/.test(clean)) return { name: 'email-link' };

  const queryStart = clean.indexOf('?');
  const pathPart = queryStart === -1 ? clean : clean.slice(0, queryStart);
  const params = new URLSearchParams(queryStart === -1 ? '' : clean.slice(queryStart + 1));
  const parts = pathPart.split('/').filter(Boolean);

  // Only follow `next` to pages of this app.
  const nextParam = params.get('next');
  const next = nextParam?.startsWith('/') ? nextParam : undefined;

  if (parts.length === 0) return { name: 'home' };
  if (parts[0] === 'shop') return { name: 'shop', category: CATEGORIES.find((c) => c === params.get('category')) };
  if (parts[0] === 'artists') return { name: 'artists' };
  if (parts[0] === 'cart') return { name: 'cart' };
  if (parts[0] === 'checkout') return { name: 'checkout' };
  if (parts[0] === 'login') return { name: 'login', next };
  if (parts[0] === 'signup') return { name: 'signup', next };
  if (parts[0] === 'forgot-password') return { name: 'forgot-password', expired: params.has('expired') };
  if (parts[0] === 'reset-password') return { name: 'reset-password' };
  if (parts[0] === 'dashboard') return { name: 'dashboard' };
  if (parts[0] === 'artist-dashboard') return { name: 'artist-dashboard' };
  if (parts[0] === 'artist-upload') return { name: 'artist-upload' };
  if (parts[0] === 'artist-profile-edit') return { name: 'artist-profile-edit' };
  if (parts[0] === 'payment-success') {
    const purchaseId = params.get('purchase') || parts[1];
    const sessionId = params.get('session') || undefined;
    if (purchaseId || sessionId) return { name: 'payment-success', purchaseId: purchaseId || undefined, sessionId };
  }
  if (parts[0] === 'payment-cancelled') {
    const artworkId = params.get('artwork') || parts[1];
    if (artworkId) return { name: 'payment-cancelled', artworkId };
  }
  if (parts[0] === 'artwork' && parts[1]) return { name: 'artwork', slug: parts[1] };
  if (parts[0] === 'artist' && parts[1]) {
    if (parts[2] === 'edit' && parts[3]) return { name: 'artist-edit-artwork', slug: parts[3] };
    return { name: 'artist', slug: parts[1] };
  }

  return { name: 'not-found' };
}

let cachedHash: string | undefined;
let cachedRoute: Route = { name: 'home' };

function getSnapshot(): Route {
  const hash = window.location.hash;
  if (hash === cachedHash) return cachedRoute;
  cachedHash = hash;
  cachedRoute = parseHash(hash);
  return cachedRoute;
}

function subscribe(callback: () => void): () => void {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Use `replace` for redirects, so the Back button doesn't return to the page that redirected. */
export function navigate(path: string, options: { replace?: boolean } = {}) {
  const target = href(path);
  if (window.location.hash === target) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (options.replace) window.location.replace(target);
  else window.location.hash = target;
  window.scrollTo({ top: 0, behavior: 'auto' });
}

export function href(path: string): string {
  return path.startsWith('#') ? path : `#${path}`;
}

/** The sign-in page, returning to the current page afterwards. */
export function loginPath(): string {
  return `/login?next=${encodeURIComponent(window.location.hash.slice(1) || '/')}`;
}
