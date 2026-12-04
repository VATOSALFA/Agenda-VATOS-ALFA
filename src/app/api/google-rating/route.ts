import { NextRequest, NextResponse } from 'next/server';
import { getGoogleRatingServerSummary } from '@/lib/google-rating';

export const revalidate = 43200; // 12 hours

function jsonWithCache(payload: Record<string, any>) {
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'public, s-maxage=43200, stale-while-revalidate=86400',
    },
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const requestedPlaceId = (searchParams.get('placeId') || '').trim();
  const payload = await getGoogleRatingServerSummary(requestedPlaceId);
  return jsonWithCache(payload);
}
