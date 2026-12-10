import type { GalleryItem, GalleryResponse } from '../../../shared/types.ts';
import { fetchJson, normalizeIsoDate } from '../env.ts';

function proxyImg(rawUrl: string): string {
  return `/api/proxy-img?url=${encodeURIComponent(rawUrl)}`;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ndash;|&mdash;/g, '–')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)));
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(text: string, maxLen = 175): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const m = cleaned.match(/^(.{25,180}?[.!?])(?:\s|$)/);
  const pick = m ? m[1] : cleaned;
  if (pick.length <= maxLen) return pick;
  return pick.slice(0, maxLen - 1).replace(/\s+\S*$/, '') + '…';
}

function extractDistanceLabel(text: string): string | undefined {
  const m = text.match(
    /\b(\d[\d,.]*(?:\s*(?:thousand|million|billion))?\s*light[\s-]*years?|\d[\d,.]*\s*(?:Mly|kly|ly|parsecs?|Mpc))\b/i,
  );
  return m ? m[1].replace(/\s+/g, ' ').trim() : undefined;
}

const KNOWN_ROMAN_TARGETS: Array<{
  re: RegExp;
  raDeg: number;
  decDeg: number;
  distanceLabel: string;
  instrument?: string;
}> = [
  {
    re: /galactic\s+center|galaxy\s+center|milky\s+way|sagittarius\s*a|herbig[\s-]*haro|star[\s-]*forming\s+region|planetary\s+nebula/i,
    raDeg: 266.42,
    decDeg: -29.01,
    distanceLabel: '26,670 light-years',
  },
  {
    re: /carina\s+nebula|gum\s*31/i,
    raDeg: 161.26,
    decDeg: -59.87,
    distanceLabel: '7,600 light-years',
  },
  {
    re: /beta\s+carin|coronagraph/i,
    raDeg: 138.3,
    decDeg: -69.72,
    distanceLabel: '113 light-years',
    instrument: 'Nancy Grace Roman · CGI Coronagraph',
  },
  {
    re: /abell\s*3128/i,
    raDeg: 52.65,
    decDeg: -52.55,
    distanceLabel: '840 million light-years',
  },
  {
    re: /fornax\s*a|ngc\s*1316|ngc\s*1317|galaxy\s+in\s+flux/i,
    raDeg: 50.67,
    decDeg: -37.21,
    distanceLabel: '62 million light-years',
  },
  {
    re: /lmc|large\s+magellanic|lha\s*120/i,
    raDeg: 80.89,
    decDeg: -69.76,
    distanceLabel: '163,000 light-years',
  },
  {
    re: /orion|m\s*42/i,
    raDeg: 83.82,
    decDeg: -5.39,
    distanceLabel: '1,344 light-years',
  },
  {
    re: /andromeda|m\s*31/i,
    raDeg: 10.68,
    decDeg: 41.27,
    distanceLabel: '2.5 million light-years',
  },
];

function matchRomanMeta(text: string): {
  raDeg: number | null;
  decDeg: number | null;
  distanceLabel?: string;
  observatory: string;
} {
  const parsedDist = extractDistanceLabel(text);
  for (const t of KNOWN_ROMAN_TARGETS) {
    if (t.re.test(text)) {
      return {
        raDeg: t.raDeg,
        decDeg: t.decDeg,
        distanceLabel: parsedDist ?? t.distanceLabel,
        observatory: t.instrument ?? 'Nancy Grace Roman · WFI',
      };
    }
  }
  return {
    raDeg: null,
    decDeg: null,
    distanceLabel: parsedDist ?? 'Sun–Earth L2 · 1.5M km',
    observatory: 'Nancy Grace Roman · WFI',
  };
}

/**
 * Live NASA Solar Dynamics Observatory (SDO) Extreme Ultraviolet (EUV) solar channels.
 * Every image updates continuously (~15 min cadence) on sdo.gsfc.nasa.gov.
 */
function buildExtremeUvItems(): GalleryItem[] {
  const nowIso = new Date().toISOString();
  const channels: Array<{
    id: string;
    code: string;
    title: string;
    subtitle: string;
    observatory: string;
  }> = [
    {
      id: 'live-sdo-aia-171',
      code: '0171',
      title: 'Solar Corona · Extreme UV 171 Å',
      subtitle:
        'Live Fe IX emission revealing quiet coronal magnetic loops at 600,000 K.',
      observatory: 'NASA SDO · AIA 171 Å EUV',
    },
    {
      id: 'live-sdo-aia-304',
      code: '0304',
      title: 'Solar Chromosphere & Prominences · 304 Å',
      subtitle:
        'Live He II extreme-UV emission tracing filaments, prominences, and active eruption zones at 50,000 K.',
      observatory: 'NASA SDO · AIA 304 Å EUV',
    },
    {
      id: 'live-sdo-aia-193',
      code: '0193',
      title: 'Hot Corona & Coronal Holes · Extreme UV 193 Å',
      subtitle:
        'Live Fe XII emission highlighting 1,000,000 K coronal plasma and high-speed solar wind holes.',
      observatory: 'NASA SDO · AIA 193 Å EUV',
    },
    {
      id: 'live-sdo-aia-211193171',
      code: '211193171',
      title: 'Multi-Temperature Solar Corona · EUV Composite',
      subtitle:
        'Live tricolor Extreme UV synthesis combining AIA 211 Å, 193 Å, and 171 Å across 600,000 K to 2,000,000 K.',
      observatory: 'NASA SDO · AIA EUV Composite',
    },
    {
      id: 'live-sdo-aia-211',
      code: '0211',
      title: 'Active Magnetic Regions · Extreme UV 211 Å',
      subtitle:
        'Live Fe XIV emission isolating hotter, magnetically active regions in the solar corona at 2,000,000 K.',
      observatory: 'NASA SDO · AIA 211 Å EUV',
    },
    {
      id: 'live-sdo-aia-131',
      code: '0131',
      title: 'Extreme Flare Plasma · Extreme UV 131 Å',
      subtitle:
        'Live Fe XX/XXIII emission sensitive to superheated solar flare cores reaching 10,000,000 K.',
      observatory: 'NASA SDO · AIA 131 Å EUV',
    },
    {
      id: 'live-sdo-aia-094',
      code: '0094',
      title: 'Flaring Corona · Extreme UV 94 Å',
      subtitle:
        'Live Fe XVIII extreme-UV capture tracking 6,000,000 K flare arcades and coronal brightening.',
      observatory: 'NASA SDO · AIA 94 Å EUV',
    },
  ];

  return channels.map((ch) => ({
    id: ch.id,
    title: ch.title,
    subtitle: ch.subtitle,
    observatory: ch.observatory,
    kind: 'live-sun',
    imageUrl: proxyImg(`https://sdo.gsfc.nasa.gov/assets/img/latest/latest_1024_${ch.code}.jpg`),
    capturedAt: nowIso,
    credit: 'NASA/SDO & the AIA, EVE, and HMI science teams',
    raDeg: null,
    decDeg: null,
    distanceLabel: '1 AU · 8.3 light-min',
  }));
}

interface WpMediaItem {
  id?: number;
  date?: string;
  date_gmt?: string;
  mime_type?: string;
  source_url?: string;
  title?: { rendered?: string };
  caption?: { rendered?: string };
  alt_text?: string;
  media_details?: { width?: number; height?: number };
}

function optimizeNasaDynamicUrl(rawUrl: string): string {
  // Append crisp 1920px resize for NASA Dynamic Image CDN so 8K plates load fast on Fire TV
  if (rawUrl.startsWith('https://assets.science.nasa.gov/dynamicimage/')) {
    const clean = rawUrl.split('?')[0];
    return `${clean}?w=1920&fit=clip`;
  }
  return rawUrl;
}

const EXCLUDE_ROMAN_RE =
  /test\s+video|yt[\s_-]*thumb|narrated|spectrum|plot|cleanroom|podcast|logo|illustration|comparison|compass|labeled|first(?:%20|\s)*7|roman['’]s\s+first\s+images|headshot|celebration|encapsulation|launch\s+pad|infographic|diagram|chart|map\s+of/i;

function isCleanRomanScienceImage(item: WpMediaItem): boolean {
  const src = item.source_url ?? '';
  const mime = (item.mime_type ?? '').toLowerCase();
  if (!src.startsWith('https://assets.science.nasa.gov/dynamicimage/')) return false;
  if (mime !== 'image/jpeg' && mime !== 'image/png') return false;
  if (!/\/missions\/rst\/(releases|science)\//i.test(src)) return false;

  const w = item.media_details?.width ?? 0;
  const h = item.media_details?.height ?? 0;
  if (w > 0 && w < 1200) return false;
  if (h > 0 && h < 650) return false;

  const title = stripHtml(item.title?.rendered ?? '');
  if (EXCLUDE_ROMAN_RE.test(title) || EXCLUDE_ROMAN_RE.test(src)) return false;
  return true;
}

function cleanRomanTitle(rawTitle: string): string {
  return stripHtml(rawTitle)
    .replace(/^Roman\s+Galaxy\s+Center\s+/i, 'Galactic Center · ')
    .replace(/^Roman\s+Fornax\s+A\s+/i, 'Fornax A · ')
    .replace(/^Roman\s+LMC\s+/i, 'Large Magellanic Cloud · ')
    .replace(/^Roman\s+First\s+Image\s+of\s+/i, '')
    .replace(/\s+crop$/i, '')
    .trim();
}

function buildCuratedRomanFallback(): GalleryItem[] {
  const plates: Array<{
    id: string;
    title: string;
    subtitle: string;
    url: string;
    date: string;
  }> = [
    {
      id: 'roman-release-carina',
      title: 'Carina Nebula Complex',
      subtitle:
        'Billion-pixel infrared mosaic from NASA’s Nancy Grace Roman Space Telescope revealing star-forming pillars and the Gum 31 bubble.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/releases/2026/12/STScI-01M9127D0NP9VQR3GVYXKY7AYM.jpg?w=1920&fit=clip',
      date: '2026-12-07T00:00:00Z',
    },
    {
      id: 'roman-release-galcen',
      title: 'Galactic Center · 300 Million Stars',
      subtitle:
        'Wide-field infrared mosaic capturing roughly 300 million stars across the dense core of our Milky Way galaxy.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/releases/2026/12/STScI-01M91239P2E7R443PXVB8R7Y3H.jpg?w=1920&fit=clip',
      date: '2026-12-08T00:00:00Z',
    },
    {
      id: 'roman-release-abell3128',
      title: 'Abell 3128 Galaxy Cluster',
      subtitle:
        'Deep wide-field survey of galaxy cluster Abell 3128 revealing gravitationally lensed galaxies and cosmic dark matter structure.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/releases/2026/12/STScI-01M8YEM6DKGDVYNZAXYC0F3DBX.jpg?w=1920&fit=clip',
      date: '2026-12-04T00:00:00Z',
    },
    {
      id: 'roman-release-fornaxa',
      title: 'Fornax A & NGC 1317',
      subtitle:
        'Wide-field infrared portrait of interacting giant elliptical galaxy Fornax A and spiral neighbor NGC 1317.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/releases/2026/12/STScI-01M90ZZTSTZEH4SZN6SVCJZVN4.jpg?w=1920&fit=clip',
      date: '2026-12-05T00:00:00Z',
    },
    {
      id: 'roman-release-galcen-core',
      title: 'Galactic Center · Close-Up on Core',
      subtitle:
        'Infrared close-up piercing dense cosmic dust lanes toward the heart of the Milky Way.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/science/first-images/galactic-center/GalaxyCenter.jpg?w=1920&fit=clip',
      date: '2026-12-08T00:00:00Z',
    },
    {
      id: 'roman-release-lmc',
      title: 'Large Magellanic Cloud · LHA 120-N 120C',
      subtitle:
        'Millions of resolved stars and glowing nebulae inside the bar of the Large Magellanic Cloud.',
      url: 'https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/science/first-images/lmc-bar/Roman%20LMC%20LHA%20120N%20120C%20crop%20.jpg?w=1920&fit=clip',
      date: '2026-12-06T00:00:00Z',
    },
  ];

  return plates.map((p) => {
    const meta = matchRomanMeta(`${p.title} ${p.subtitle}`);
    return {
      id: p.id,
      title: p.title,
      subtitle: p.subtitle,
      observatory: meta.observatory,
      kind: 'roman',
      imageUrl: proxyImg(p.url),
      capturedAt: p.date,
      credit: 'NASA, STScI, Roman Science Team',
      raDeg: meta.raDeg,
      decDeg: meta.decDeg,
      distanceLabel: meta.distanceLabel,
    };
  });
}

async function fetchRomanImages(): Promise<GalleryItem[]> {
  // Query NASA Science WordPress Media API live for latest Nancy Grace Roman science releases
  const queries = [
    'https://science.nasa.gov/wp-json/wp/v2/media?search=Roman&per_page=60&orderby=date&order=desc',
    'https://science.nasa.gov/wp-json/wp/v2/media?search=Abell+3128&per_page=15&orderby=date&order=desc',
    'https://science.nasa.gov/wp-json/wp/v2/media?search=Fornax+A&per_page=15&orderby=date&order=desc',
  ];

  const settled = await Promise.allSettled(
    queries.map((u) => fetchJson<WpMediaItem[]>(u, 8000)),
  );

  const raw: WpMediaItem[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      raw.push(...r.value);
    }
  }

  // Prioritize flagship /releases/ plates ahead of close-up detail crops, newest first
  const candidates = raw.filter(isCleanRomanScienceImage).sort((a, b) => {
    const aRel = /\/missions\/rst\/releases\//i.test(a.source_url ?? '') ? 1 : 0;
    const bRel = /\/missions\/rst\/releases\//i.test(b.source_url ?? '') ? 1 : 0;
    if (aRel !== bRel) return bRel - aRel;
    return Date.parse(b.date_gmt ?? b.date ?? '') - Date.parse(a.date_gmt ?? a.date ?? '');
  });

  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const primary: GalleryItem[] = [];
  const secondary: GalleryItem[] = [];
  const seenTargets = new Set<string>();

  for (const m of candidates) {
    if (primary.length + secondary.length >= 16) break;
    const src = m.source_url!;
    // Normalize base filename (ignore .png vs .jpg duplicates of the same plate)
    const fileStem = src.split('?')[0].replace(/\.(jpg|jpeg|png)$/i, '').toLowerCase();
    const title = cleanRomanTitle(m.title?.rendered ?? 'Nancy Grace Roman Observation');
    const titleKey = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (seenUrls.has(fileStem) || seenTitles.has(titleKey)) continue;
    seenUrls.add(fileStem);
    seenTitles.add(titleKey);

    const captionClean = stripHtml(m.caption?.rendered ?? '') || stripHtml(m.alt_text ?? '');
    const meta = matchRomanMeta(`${title} ${captionClean} ${src}`);

    const entry: GalleryItem = {
      id: `roman-${m.id ?? primary.length + secondary.length}`,
      title,
      subtitle:
        firstSentence(captionClean) ||
        'Wide-field infrared deep-space observation captured by NASA’s Nancy Grace Roman Space Telescope.',
      observatory: meta.observatory,
      kind: 'roman',
      imageUrl: proxyImg(optimizeNasaDynamicUrl(src)),
      capturedAt: normalizeIsoDate(m.date_gmt ?? m.date),
      credit: 'NASA, STScI, Nancy Grace Roman Science Team',
      raDeg: meta.raDeg,
      decDeg: meta.decDeg,
      distanceLabel: meta.distanceLabel,
    };

    const targetKey = meta.raDeg !== null ? `${meta.raDeg}:${meta.decDeg}` : titleKey;
    if (!seenTargets.has(targetKey)) {
      seenTargets.add(targetKey);
      primary.push(entry);
    } else {
      secondary.push(entry);
    }
  }

  const items = [...primary, ...secondary].slice(0, 12);
  return items.length > 0 ? items : buildCuratedRomanFallback();
}

export async function fetchGallery(
  previousItems?: GalleryItem[],
): Promise<GalleryResponse> {
  const euvItems = buildExtremeUvItems();

  let romanItems: GalleryItem[] = [];
  try {
    romanItems = await fetchRomanImages();
  } catch {
    romanItems = (previousItems ?? []).filter((i) => i.kind === 'roman');
    if (romanItems.length === 0) {
      romanItems = buildCuratedRomanFallback();
    }
  }

  // Interleave strictly between live SDO Extreme UV solar captures and latest Nancy Grace Roman science plates
  const interleaved: GalleryItem[] = [];
  const maxLen = Math.max(euvItems.length, romanItems.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < euvItems.length) interleaved.push(euvItems[i]);
    if (i < romanItems.length) interleaved.push(romanItems[i]);
  }

  return {
    generatedAt: new Date().toISOString(),
    items: interleaved.slice(0, 20),
  };
}
