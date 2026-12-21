import { supabase } from '@/lib/supabase';
import type { Artist, ArtCategory, Artwork, ArtworkWithArtist, ArtworkImage, ReviewWithReviewer, Profile, OrderWithItems, WishlistItem, Purchase, PurchaseWithDetails, StripeConnectStatus } from '@/lib/types';

// `artists.*` is not readable: the Stripe columns are private.
const ARTIST_COLUMNS =
  'id, user_id, name, slug, tagline, bio, portrait_url, location, specialties, featured, website, instagram, twitter, stripe_charges_enabled, created_at';
const ARTWORK_WITH_ARTIST = `*, artist:artists(${ARTIST_COLUMNS})`;
const PURCHASE_WITH_DETAILS = `*, artwork:artworks(*), artist:artists(${ARTIST_COLUMNS})`;

export async function fetchAllArtists(): Promise<Artist[]> {
  const { data, error } = await supabase
    .from('artists')
    .select(ARTIST_COLUMNS)
    .order('name');
  if (error) throw error;
  return data as unknown as Artist[];
}

export async function fetchArtistBySlug(slug: string): Promise<Artist | null> {
  const { data, error } = await supabase
    .from('artists')
    .select(ARTIST_COLUMNS)
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as Artist) ?? null;
}

export async function fetchArtistByUserId(userId: string): Promise<Artist | null> {
  const { data, error } = await supabase
    .from('artists')
    .select(ARTIST_COLUMNS)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as Artist) ?? null;
}

export interface ArtworkFilters {
  category?: ArtCategory | null;
  sort?: 'newest' | 'price-asc' | 'price-desc' | 'title';
  search?: string;
  offset?: number;
  limit?: number;
}

export interface ArtworkPage {
  items: ArtworkWithArtist[];
  total: number;
  hasMore: boolean;
}

const DEFAULT_PAGE_SIZE = 24;

export async function fetchArtworks(filters: ArtworkFilters = {}): Promise<ArtworkPage> {
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? DEFAULT_PAGE_SIZE;

  let query = supabase
    .from('artworks')
    .select(ARTWORK_WITH_ARTIST, { count: 'exact' })
    .eq('status', 'available');

  if (filters.category) {
    query = query.eq('category', filters.category);
  }
  if (filters.search) {
    // Treat %, _ and \ as ordinary characters rather than wildcards.
    query = query.ilike('title', `%${filters.search.replace(/[%_\\]/g, '\\$&')}%`);
  }

  switch (filters.sort) {
    case 'price-asc':
      query = query.order('price', { ascending: true });
      break;
    case 'price-desc':
      query = query.order('price', { ascending: false });
      break;
    case 'title':
      query = query.order('title', { ascending: true });
      break;
    default:
      query = query.order('created_at', { ascending: false });
  }

  // The id makes the order stable, so pages never repeat or skip a piece.
  const { data, error, count } = await query.order('id').range(offset, offset + limit - 1);
  if (error) throw error;
  const total = count ?? 0;
  return {
    items: data as unknown as ArtworkWithArtist[],
    total,
    hasMore: offset + limit < total,
  };
}

export async function fetchCuratedArtworks(limit = 8): Promise<ArtworkWithArtist[]> {
  const { data, error } = await supabase
    .from('artworks')
    .select(ARTWORK_WITH_ARTIST)
    .eq('curated', true)
    .eq('status', 'available')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data as unknown as ArtworkWithArtist[];
}

export async function fetchArtworkBySlug(slug: string): Promise<ArtworkWithArtist | null> {
  const { data, error } = await supabase
    .from('artworks')
    .select(ARTWORK_WITH_ARTIST)
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as ArtworkWithArtist) ?? null;
}

/** Artworks that no longer exist are missing from the result. */
export async function fetchArtworksByIds(ids: string[]): Promise<ArtworkWithArtist[]> {
  const { data, error } = await supabase.from('artworks').select(ARTWORK_WITH_ARTIST).in('id', ids);
  if (error) throw error;
  return data as unknown as ArtworkWithArtist[];
}

export async function fetchArtworksByArtist(artistId: string): Promise<Artwork[]> {
  const { data, error } = await supabase
    .from('artworks')
    .select('*')
    .eq('artist_id', artistId)
    .neq('status', 'archived')
    .order('featured', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as Artwork[];
}

export async function fetchRelatedArtworks(
  artwork: Artwork,
  limit = 4,
): Promise<ArtworkWithArtist[]> {
  const { data, error } = await supabase
    .from('artworks')
    .select(ARTWORK_WITH_ARTIST)
    .eq('artist_id', artwork.artist_id)
    .eq('status', 'available')
    .neq('id', artwork.id)
    .order('featured', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data as unknown as ArtworkWithArtist[];
}

export async function fetchArtworkImages(artworkId: string): Promise<ArtworkImage[]> {
  const { data, error } = await supabase
    .from('artwork_images')
    .select('*')
    .eq('artwork_id', artworkId)
    .order('position', { ascending: true });
  if (error) throw error;
  return data as ArtworkImage[];
}

export async function fetchReviews(artworkId: string): Promise<ReviewWithReviewer[]> {
  const { data, error } = await supabase
    .from('reviews')
    .select('*, reviewer:profiles!reviews_user_id_profiles_fkey(*)')
    .eq('artwork_id', artworkId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as ReviewWithReviewer[];
}

export async function addReview(artworkId: string, rating: number, comment: string): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from('reviews')
    .insert({ artwork_id: artworkId, rating, comment });
  return { error: error?.message ?? null };
}

export async function toggleWishlist(artworkId: string): Promise<{ wishlisted: boolean; error: string | null }> {
  const { data: existing } = await supabase
    .from('wishlist')
    .select('artwork_id')
    .eq('artwork_id', artworkId)
    .maybeSingle();

  if (existing) {
    const { error } = await supabase.from('wishlist').delete().eq('artwork_id', artworkId);
    return { wishlisted: false, error: error?.message ?? null };
  }
  const { error } = await supabase.from('wishlist').insert({ artwork_id: artworkId });
  return { wishlisted: true, error: error?.message ?? null };
}

export async function isWishlisted(artworkId: string): Promise<boolean> {
  const { data } = await supabase
    .from('wishlist')
    .select('artwork_id')
    .eq('artwork_id', artworkId)
    .maybeSingle();
  return !!data;
}

export async function fetchWishlist(): Promise<WishlistItem[]> {
  const { data, error } = await supabase
    .from('wishlist')
    .select(`artwork_id, user_id, created_at, artwork:artworks(${ARTWORK_WITH_ARTIST})`)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as WishlistItem[];
}

export async function toggleFollow(artistId: string): Promise<{ following: boolean; error: string | null }> {
  // `follows` is publicly readable (follower counts need to be), so the
  // existence check must be scoped to the current user explicitly — without
  // it, this matches ANY user's follow row for this artist, not just ours.
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { following: false, error: 'Please sign in.' };

  const { data: existing } = await supabase
    .from('follows')
    .select('artist_id')
    .eq('artist_id', artistId)
    .eq('follower_id', user.id)
    .maybeSingle();

  if (existing) {
    const { error } = await supabase.from('follows').delete().eq('artist_id', artistId).eq('follower_id', user.id);
    return { following: false, error: error?.message ?? null };
  }
  const { error } = await supabase.from('follows').insert({ artist_id: artistId, follower_id: user.id });
  return { following: true, error: error?.message ?? null };
}

export async function isFollowing(artistId: string): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data } = await supabase
    .from('follows')
    .select('artist_id')
    .eq('artist_id', artistId)
    .eq('follower_id', user.id)
    .maybeSingle();
  return !!data;
}

export async function fetchFollowedArtists(userId: string): Promise<Artist[]> {
  const { data, error } = await supabase
    .from('follows')
    .select(`artist:artists(${ARTIST_COLUMNS})`)
    .eq('follower_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data as unknown as { artist: Artist | null }[])
    .map((row) => row.artist)
    .filter((a): a is Artist => a !== null);
}

export async function fetchFollowerCount(artistId: string): Promise<number> {
  const { count, error } = await supabase
    .from('follows')
    .select('*', { count: 'exact', head: true })
    .eq('artist_id', artistId);
  if (error) return 0;
  return count ?? 0;
}

export async function fetchOrders(): Promise<OrderWithItems[]> {
  const { data, error } = await supabase
    .from('orders')
    .select('*, items:order_items(*)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as OrderWithItems[];
}

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB

export async function uploadArtworkImage(file: File, userId: string): Promise<{ url: string | null; error: string | null }> {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return { url: null, error: 'Please upload a JPEG, PNG, WebP, or GIF image.' };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { url: null, error: 'Image is too large. Please upload a file under 8MB.' };
  }

  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'jpg';
  const fileName = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error: upErr } = await supabase.storage.from('artworks').upload(fileName, file, { cacheControl: '3600', upsert: false });
  if (upErr) return { url: null, error: upErr.message };

  const { data } = supabase.storage.from('artworks').getPublicUrl(fileName);
  return { url: data.publicUrl, error: null };
}

const PUBLIC_IMAGE_PATH = '/storage/v1/object/public/artworks/';

/** Best effort: a leftover file is harmless, so failures are only logged. */
async function removeStoredImages(urls: string[]): Promise<void> {
  const paths = urls.filter((url) => url.includes(PUBLIC_IMAGE_PATH)).map((url) => url.split(PUBLIC_IMAGE_PATH)[1]);
  if (paths.length === 0) return;
  const { error } = await supabase.storage.from('artworks').remove(paths);
  if (error) console.error('Failed to remove stored images', error);
}

function slugify(text: string): string {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export async function createArtwork(
  artistId: string,
  input: {
    title: string;
    description: string;
    price: number;
    medium: string;
    category: ArtCategory;
    year: number;
    width_cm: number;
    height_cm: number;
    image_url: string;
    style: string;
    shipping_info: string;
    featured: boolean;
    curated: boolean;
  },
  additionalImages: string[] = [],
): Promise<{ slug: string | null; error: string | null }> {
  const slug = `${slugify(input.title)}-${Math.random().toString(36).slice(2, 6)}`;
  const { data, error } = await supabase
    .from('artworks')
    .insert({
      artist_id: artistId,
      title: input.title,
      slug,
      description: input.description || null,
      price: input.price,
      medium: input.medium || null,
      category: input.category,
      year: input.year || null,
      width_cm: input.width_cm || null,
      height_cm: input.height_cm || null,
      image_url: input.image_url,
      style: input.style || null,
      shipping_info: input.shipping_info || null,
      featured: input.featured,
      curated: input.curated,
      status: 'available',
    })
    .select('id, slug')
    .single();

  if (error || !data) return { slug: null, error: error?.message ?? 'Failed to create artwork' };

  if (additionalImages.length > 0) {
    const imgs = additionalImages.map((url, i) => ({
      artwork_id: data.id,
      image_url: url,
      position: i,
    }));
    const { error: imagesError } = await supabase.from('artwork_images').insert(imgs);
    if (imagesError) {
      return { slug: data.slug, error: 'Your artwork was published, but the additional images could not be saved. Please add them again by editing the artwork.' };
    }
  }

  return { slug: data.slug, error: null };
}

export async function updateArtwork(
  artworkId: string,
  input: Partial<{
    title: string;
    description: string;
    price: number;
    medium: string;
    category: ArtCategory;
    year: number | null;
    width_cm: number | null;
    height_cm: number | null;
    image_url: string;
    style: string;
    shipping_info: string;
    featured: boolean;
    curated: boolean;
  }>,
  additionalImages: string[],
): Promise<{ error: string | null }> {
  // Row-level security turns a forbidden update into "0 rows", not an error.
  const { data, error } = await supabase.from('artworks').update(input).eq('id', artworkId).select('id');
  if (error) return { error: error.message };
  if (data.length === 0) return { error: 'You can only edit your own artwork.' };
  return replaceArtworkImages(artworkId, additionalImages);
}

async function replaceArtworkImages(artworkId: string, urls: string[]): Promise<{ error: string | null }> {
  const failed = { error: 'Your changes were saved, but the additional images could not be updated. Please try again.' };
  const existing = await fetchArtworkImages(artworkId).catch(() => null);
  if (!existing) return failed;
  if (existing.map((i) => i.image_url).join('\n') === urls.join('\n')) return { error: null };

  // Insert before deleting, so a failure in between never loses images.
  if (urls.length > 0) {
    const { error } = await supabase
      .from('artwork_images')
      .insert(urls.map((image_url, position) => ({ artwork_id: artworkId, image_url, position })));
    if (error) return failed;
  }
  if (existing.length > 0) {
    const { error } = await supabase.from('artwork_images').delete().in('id', existing.map((i) => i.id));
    if (error) return failed;
    await removeStoredImages(existing.map((i) => i.image_url).filter((url) => !urls.includes(url)));
  }
  return { error: null };
}

const FOREIGN_KEY_VIOLATION = '23503';

export async function deleteArtwork(artwork: Artwork): Promise<{ error: string | null }> {
  const images = await fetchArtworkImages(artwork.id).catch(() => []);
  const { data, error } = await supabase.from('artworks').delete().eq('id', artwork.id).select('id');

  if (error?.code === FOREIGN_KEY_VIOLATION) {
    // A past checkout refers to it, so it has to stay on record. Hide it instead.
    const { data: archived, error: archiveError } = await supabase
      .from('artworks')
      .update({ status: 'archived' })
      .eq('id', artwork.id)
      .select('id');
    return { error: archiveError || archived.length === 0 ? 'Reserved or sold artwork cannot be deleted.' : null };
  }
  if (error) return { error: error.message };
  if (data.length === 0) return { error: 'You can only delete your own artwork.' };

  await removeStoredImages([artwork.image_url, ...images.map((i) => i.image_url)]);
  return { error: null };
}

export async function createArtistProfile(
  userId: string,
  input: { name: string; tagline: string; bio: string; location: string; specialties: string[]; portrait_url: string; website: string; instagram: string; twitter: string },
): Promise<{ slug: string | null; error: string | null }> {
  const slug = `${slugify(input.name)}-${Math.random().toString(36).slice(2, 6)}`;
  const { data, error } = await supabase
    .from('artists')
    .insert({
      user_id: userId,
      name: input.name,
      slug,
      tagline: input.tagline || null,
      bio: input.bio || null,
      location: input.location || null,
      specialties: input.specialties,
      portrait_url: input.portrait_url || null,
      website: input.website || null,
      instagram: input.instagram || null,
      twitter: input.twitter || null,
    })
    .select('slug')
    .single();

  if (error) return { slug: null, error: error.message };

  const { error: roleError } = await supabase.rpc('set_user_role', { target_user_id: userId, new_role: 'artist' });
  if (roleError) console.error('Failed to set artist role', roleError);

  return { slug: data.slug, error: null };
}

export async function updateArtistProfile(
  artistId: string,
  input: Partial<{ name: string; tagline: string; bio: string; location: string; specialties: string[]; portrait_url: string; website: string; instagram: string; twitter: string }>,
): Promise<{ error: string | null }> {
  const { data, error } = await supabase.from('artists').update(input).eq('id', artistId).select('id');
  if (error) return { error: error.message };
  return { error: data.length === 0 ? 'You can only edit your own profile.' : null };
}

export async function fetchProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as Profile) ?? null;
}

// ============================================================
// Stripe Connect — edge function calls
// ============================================================

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

async function callEdgeFunction(name: string, body: Record<string, unknown>): Promise<{ data: Record<string, unknown> | null; error: string | null }> {
  try {
    const { data: session } = await supabase.auth.getSession();
    const token = session?.session?.access_token;
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token ?? SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return { data: null, error: (json as { error?: string } | null)?.error ?? 'Request failed' };
    }
    return { data: json as Record<string, unknown>, error: null };
  } catch {
    return { data: null, error: 'Network error. Please check your connection and try again.' };
  }
}

export async function startStripeConnect(): Promise<{ url: string | null; error: string | null }> {
  const { data, error } = await callEdgeFunction('stripe-connect', {});
  if (error) return { url: null, error };
  return { url: (data as { url?: string }).url ?? null, error: null };
}

export async function getStripeConnectStatus(): Promise<{ status: StripeConnectStatus | null; error: string | null }> {
  const { data, error } = await callEdgeFunction('stripe-connect-status', {});
  if (error) return { status: null, error };
  return { status: data as unknown as StripeConnectStatus, error: null };
}

export async function startStripeCheckout(artworkId: string): Promise<{ url: string | null; error: string | null }> {
  const { data, error } = await callEdgeFunction('stripe-checkout', { artworkId });
  if (error) return { url: null, error };
  return { url: (data as { url?: string }).url ?? null, error: null };
}

// Cart checkout must be called once per artist group — a Stripe Checkout
// Session can only transfer to one connected account, so a cart spanning
// multiple artists is split (client-side, by artist) into one call per group.
export async function startStripeCartCheckout(artworkIds: string[]): Promise<{ url: string | null; error: string | null }> {
  const { data, error } = await callEdgeFunction('stripe-cart-checkout', { artworkIds });
  if (error) return { url: null, error };
  return { url: (data as { url?: string }).url ?? null, error: null };
}

/** Frees artwork the buyer reserved by starting, but not finishing, a checkout. */
export async function cancelStripeCheckout(artworkId: string): Promise<{ error: string | null }> {
  const { error } = await callEdgeFunction('stripe-cancel-checkout', { artworkId });
  return { error };
}

/** The user's own purchases of one artwork, e.g. to see if they may review it. */
export async function fetchOwnPurchaseStatuses(artworkId: string, userId: string): Promise<Purchase['status'][]> {
  const { data, error } = await supabase
    .from('purchases')
    .select('status')
    .eq('artwork_id', artworkId)
    .eq('buyer_id', userId);
  if (error) throw error;
  return data.map((p) => p.status);
}

export async function fetchPurchase(purchaseId: string): Promise<PurchaseWithDetails | null> {
  const { data, error } = await supabase
    .from('purchases')
    .select(PURCHASE_WITH_DETAILS)
    .eq('id', purchaseId)
    .maybeSingle();
  if (error) return null;
  return data as unknown as PurchaseWithDetails;
}

export async function fetchPurchasesBySessionId(sessionId: string): Promise<PurchaseWithDetails[]> {
  const { data, error } = await supabase
    .from('purchases')
    .select(PURCHASE_WITH_DETAILS)
    .eq('stripe_checkout_session_id', sessionId)
    .order('created_at', { ascending: true });
  if (error) return [];
  return data as unknown as PurchaseWithDetails[];
}

export async function fetchBuyerPurchases(buyerId: string): Promise<PurchaseWithDetails[]> {
  // RLS also exposes purchases where the user is the seller, so scope to buyer.
  const { data, error } = await supabase
    .from('purchases')
    .select(PURCHASE_WITH_DETAILS)
    .eq('buyer_id', buyerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as PurchaseWithDetails[];
}

export async function fetchArtistPurchases(artistId: string): Promise<PurchaseWithDetails[]> {
  const { data, error } = await supabase
    .from('purchases')
    .select(PURCHASE_WITH_DETAILS)
    .eq('seller_id', artistId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as unknown as PurchaseWithDetails[];
}
