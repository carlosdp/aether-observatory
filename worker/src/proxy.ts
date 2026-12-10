import { CORS_HEADERS, getDefaultCache, USER_AGENT } from './env.ts';

export const ALLOWED_IMAGE_HOSTS = new Set<string>([
  'sdo.gsfc.nasa.gov',
  'assets.science.nasa.gov',
  'science.nasa.gov',
  'cdn.star.nesdis.noaa.gov',
  'live.staticflickr.com',
  'cdn.esawebb.org',
  'cdn.esahubble.org',
  'esawebb.org',
  'esahubble.org',
  'images-assets.nasa.gov',
  'mars.nasa.gov',
  'apod.nasa.gov',
  'cdn.spacetelescope.org',
]);

export function validateProxyImageUrl(rawUrl: string | null): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function handleProxyImage(
  request: Request,
  ctx?: ExecutionContext,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const targetParam = reqUrl.searchParams.get('url');
  const target = validateProxyImageUrl(targetParam);

  if (!target) {
    return new Response(
      JSON.stringify({ error: 'Forbidden: URL must be HTTPS on an allowlisted imagery host.' }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      },
    );
  }

  const cache = getDefaultCache();
  const cacheKey = new Request(reqUrl.toString(), { method: 'GET' });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: `Upstream image fetch failed: ${(err as Error).message}` }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      },
    );
  }

  // Defense in depth: ensure redirect destination remained on an allowlisted HTTPS host
  if (upstream.url) {
    const finalCheck = validateProxyImageUrl(upstream.url);
    if (!finalCheck) {
      return new Response(
        JSON.stringify({ error: 'Forbidden: redirect exited allowlisted hosts.' }),
        {
          status: 403,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        },
      );
    }
  }

  if (!upstream.ok) {
    return new Response(
      JSON.stringify({ error: `Upstream returned HTTP ${upstream.status}` }),
      {
        status: upstream.status === 404 ? 404 : 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      },
    );
  }

  const contentType = upstream.headers.get('content-type') || 'image/jpeg';
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': 'public, max-age=600',
    ...CORS_HEADERS,
  });
  const etag = upstream.headers.get('etag');
  if (etag) headers.set('ETag', etag);
  const lastModified = upstream.headers.get('last-modified');
  if (lastModified) headers.set('Last-Modified', lastModified);

  const response = new Response(upstream.body, {
    status: 200,
    headers,
  });

  if (cache) {
    const putPromise = cache.put(cacheKey, response.clone());
    if (ctx) {
      ctx.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }

  return response;
}
