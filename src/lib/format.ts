import type { Artwork } from '@/lib/types';

/** Shows cents only when there are any, so $80 stays short and $12.50 isn't rounded to $13. */
export function formatPrice(value: number): string {
  const digits = Number.isInteger(value) ? 0 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** What the public may see: the price while a piece is for sale, never what it sold for. */
export function priceLabel(artwork: Pick<Artwork, 'status' | 'price'>): string {
  if (artwork.status === 'sold') return 'Sold';
  if (artwork.status === 'archived' || artwork.price === null) return 'No longer for sale';
  return formatPrice(Number(artwork.price));
}

export function formatDimensions(
  widthCm: number | null,
  heightCm: number | null,
): string | null {
  if (!widthCm || !heightCm) return null;
  const wIn = (widthCm / 2.54).toFixed(1).replace(/\.0$/, '');
  const hIn = (heightCm / 2.54).toFixed(1).replace(/\.0$/, '');
  return `${widthCm} × ${heightCm} cm (${wIn} × ${hIn} in)`;
}

/**
 * A safe link for a URL typed by a user, or null. Adds a missing https:// and
 * rejects schemes such as javascript: that would run code when clicked.
 */
export function externalUrl(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A profile link from either a full URL or a handle such as "@name". */
export function socialUrl(site: string, value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^https?:/i.test(trimmed) || trimmed.includes('/')) return externalUrl(trimmed);
  return `https://${site}/${encodeURIComponent(trimmed.replace(/^@/, ''))}`;
}
