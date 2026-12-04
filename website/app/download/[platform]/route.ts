import { NextRequest, NextResponse } from 'next/server';
import { latestDownloadUrl, PLATFORMS, Platform } from '@/lib/releases';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const { platform } = await params;
  if (!(PLATFORMS as readonly string[]).includes(platform)) {
    return new NextResponse('Unknown platform', { status: 404 });
  }

  const url = await latestDownloadUrl(platform as Platform);
  if (!url) {
    return NextResponse.json({ ok: false, error: 'NO_RELEASE' }, { status: 503 });
  }

  const response = NextResponse.redirect(url);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
