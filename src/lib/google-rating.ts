const DEFAULT_PLACE_ID = process.env.GOOGLE_MAPS_PLACE_ID || 'ChIJxQ4hagBb04URwQM4y5UsX-U';
const OFFICIAL_QUERY = 'VATOS ALFA Barber Shop Av. Sombrerete 1001, Col. Cipreses, Querétaro';
const ALLOWED_PLACE_IDS = new Set<string>(
  [DEFAULT_PLACE_ID, 'ChIJxQ4hagBb04URwQM4y5UsX-U'].filter(Boolean)
);

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const ratingCacheGlobal = globalThis as typeof globalThis & {
  __vaGoogleRatingCache?: Map<string, { payload: GoogleRatingSummary; expiresAt: number }>;
};

export interface GoogleRatingSummary {
  rating: number;
  userRatingCount: number | null;
  googleMapsUri: string;
  source: string;
}

export async function getGoogleRatingServerSummary(requestedPlaceId?: string | null): Promise<GoogleRatingSummary> {
  const cleanId = String(requestedPlaceId || '').trim();
  const placeId = ALLOWED_PLACE_IDS.has(cleanId) ? cleanId : DEFAULT_PLACE_ID;

  const cache = (ratingCacheGlobal.__vaGoogleRatingCache ??= new Map());
  const cached = cache.get(placeId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.payload;
  }

  const defaultMapsUri = `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;

  const apiKey =
    process.env.GOOGLE_PLACES_API_KEY ||
    process.env.GOOGLE_MAPS_API_KEY ||
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ||
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    '';

  if (apiKey) {
    try {
      const v1PlaceRes = await fetch(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=es`,
        {
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-FieldMask': 'rating,userRatingCount,googleMapsUri',
          },
          next: { revalidate: 43200 },
        }
      );
      if (v1PlaceRes.ok) {
        const v1PlaceData = await v1PlaceRes.json();
        if (v1PlaceData && typeof v1PlaceData.rating === 'number') {
          const payload: GoogleRatingSummary = {
            rating: Number(v1PlaceData.rating.toFixed(1)),
            userRatingCount: v1PlaceData.userRatingCount ?? 102,
            googleMapsUri: v1PlaceData.googleMapsUri || defaultMapsUri,
            source: 'google_places_v1_details',
          };
          cache.set(placeId, { payload, expiresAt: Date.now() + CACHE_TTL_MS });
          return payload;
        }
      }

      const v1Res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'places.rating,places.userRatingCount,places.googleMapsUri',
        },
        body: JSON.stringify({
          textQuery: OFFICIAL_QUERY,
          languageCode: 'es',
        }),
        next: { revalidate: 43200 },
      });

      if (v1Res.ok) {
        const v1Data = await v1Res.json();
        const place = v1Data?.places?.[0];
        if (place && typeof place.rating === 'number') {
          const payload: GoogleRatingSummary = {
            rating: Number(place.rating.toFixed(1)),
            userRatingCount: place.userRatingCount || null,
            googleMapsUri: place.googleMapsUri || defaultMapsUri,
            source: 'google_places_v1',
          };
          cache.set(placeId, { payload, expiresAt: Date.now() + CACHE_TTL_MS });
          return payload;
        }
      }
    } catch (err) {
      console.warn('[google-rating] Places API warning:', err);
    }
  }

  const fallbackPayload: GoogleRatingSummary = {
    rating: 4.5,
    userRatingCount: 102,
    googleMapsUri: defaultMapsUri,
    source: 'fallback',
  };
  cache.set(placeId, { payload: fallbackPayload, expiresAt: Date.now() + 30 * 60 * 1000 });
  return fallbackPayload;
}
