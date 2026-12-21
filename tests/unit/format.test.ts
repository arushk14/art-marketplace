import { describe, expect, it } from 'vitest';
import { externalUrl, formatPrice, priceLabel, socialUrl } from '@/lib/format';

describe('prices', () => {
  it('shows cents only when there are any', () => {
    expect(formatPrice(80)).toBe('$80');
    expect(formatPrice(12.5)).toBe('$12.50');
    expect(formatPrice(123456.78)).toBe('$123,456.78');
  });

  it('shows the price only while a piece can be bought', () => {
    expect(priceLabel({ status: 'available', price: 100 })).toBe('$100');
    expect(priceLabel({ status: 'pending', price: 100 })).toBe('$100');
    expect(priceLabel({ status: 'sold', price: null })).toBe('Sold');
    // Even if the database still held the amount.
    expect(priceLabel({ status: 'sold', price: 100 })).toBe('Sold');
  });
});

describe('links typed by users', () => {
  it('adds a missing scheme', () => {
    expect(externalUrl('ana.example.com')).toBe('https://ana.example.com/');
    expect(externalUrl(' http://ana.example.com/a ')).toBe('http://ana.example.com/a');
  });

  it.each(['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x', '', null])(
    'never links to %j',
    (value) => {
      const url = externalUrl(value);
      expect(url === null || url.startsWith('https://')).toBe(true);
    },
  );

  it('turns handles into profile links', () => {
    expect(socialUrl('instagram.com', '@ana')).toBe('https://instagram.com/ana');
    expect(socialUrl('instagram.com', 'instagram.com/ana')).toBe('https://instagram.com/ana');
    expect(socialUrl('instagram.com', 'https://instagram.com/ana')).toBe('https://instagram.com/ana');
    expect(socialUrl('instagram.com', 'javascript:alert(1)//')).toBeNull();
  });
});
