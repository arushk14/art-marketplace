import { useCallback, useEffect, useState } from 'react';
import { cartStore, useCart } from '@/lib/cart';
import { fetchArtworksByIds } from '@/lib/data';

/**
 * Cart items are saved in the browser and can go stale. Updates their prices
 * and drops pieces that were sold or removed. Returns the dropped titles.
 */
export function useCartRefresh(): { removed: string[]; refresh: () => Promise<void> } {
  const items = useCart();
  const ids = items.map((i) => i.artworkId).join(',');
  const [removed, setRemoved] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    if (!ids) return;
    const checked = ids.split(',');
    try {
      const artworks = new Map((await fetchArtworksByIds(checked)).map((a) => [a.id, a]));
      const gone: string[] = [];
      cartStore.refresh((item) => {
        if (!checked.includes(item.artworkId)) return item;
        const artwork = artworks.get(item.artworkId);
        // 'pending' stays: it may be this buyer's own unfinished checkout.
        if (!artwork || artwork.price === null || !['available', 'pending'].includes(artwork.status)) {
          gone.push(item.title);
          return null;
        }
        return { ...item, title: artwork.title, price: Number(artwork.price), image_url: artwork.image_url, artistId: artwork.artist_id };
      });
      if (gone.length > 0) setRemoved((current) => [...new Set([...current, ...gone])]);
    } catch (err) {
      // The server checks availability and price again at checkout.
      console.error('Failed to refresh cart', err);
    }
  }, [ids]);

  useEffect(() => { refresh(); }, [refresh]);

  return { removed, refresh };
}
