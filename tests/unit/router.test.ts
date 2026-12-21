import { describe, expect, it } from 'vitest';
import { parseHash } from '@/lib/router';

describe('parseHash', () => {
  it('parses the pages that Stripe returns to', () => {
    expect(parseHash('#/payment-success?session=cs_test_1')).toMatchObject({ name: 'payment-success', sessionId: 'cs_test_1' });
    expect(parseHash('#/payment-cancelled?artwork=abc')).toEqual({ name: 'payment-cancelled', artworkId: 'abc' });
  });

  it('recognises the links in Supabase emails', () => {
    expect(parseHash('#access_token=x&type=recovery')).toEqual({ name: 'email-link' });
    expect(parseHash('#error=access_denied&error_description=expired')).toEqual({ name: 'email-link' });
  });

  it('accepts only known categories', () => {
    expect(parseHash('#/shop?category=Painting')).toEqual({ name: 'shop', category: 'Painting' });
    expect(parseHash('#/shop?category=Nope')).toEqual({ name: 'shop', category: undefined });
  });

  it('returns to pages of this app only after signing in', () => {
    expect(parseHash('#/login?next=%2Fartwork%2Fa')).toEqual({ name: 'login', next: '/artwork/a' });
    expect(parseHash('#/login?next=https%3A%2F%2Fevil.example')).toEqual({ name: 'login', next: undefined });
  });

  it('falls back to not found', () => {
    expect(parseHash('')).toEqual({ name: 'home' });
    expect(parseHash('#/confirmation')).toEqual({ name: 'not-found' });
  });
});
