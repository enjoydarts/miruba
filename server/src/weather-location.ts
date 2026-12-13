const areaHierarchyUrl = "https://www.jma.go.jp/bosai/common/const/area.json";
const heartRailsUrl = "https://geoapi.heartrails.com/api/json";
const areaHierarchyCacheUrl = "https://api.miruba.app/__internal/weather/jma-area-hierarchy";
const areaCacheSeconds = 24 * 60 * 60;
const maxAreaBytes = 600 * 1024;
// The first two digits of a JMA municipality code identify its prefecture.
const prefectures = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県",
  "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県",
  "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

interface AreaNode {
  name: string;
  enName?: string;
  parent?: string;
}

interface JmaHierarchy {
  offices: Record<string, AreaNode>;
  class10s: Record<string, AreaNode>;
  class15s: Record<string, AreaNode>;
  class20s: Record<string, AreaNode>;
}

export interface JmaArea {
  officeCode: string;
  forecastAreaCode: string;
  locality: string;
}

export interface JapaneseLocality {
  prefecture: string;
  city: string;
}

/** Look up the Japanese prefecture and municipality nearest a point in Japan. */
export async function resolveHeartRailsLocality(
  latitude: number,
  longitude: number,
  fetcher: typeof fetch = fetch,
): Promise<JapaneseLocality | null> {
  if (latitude < 24 || latitude > 46 || longitude < 122 || longitude > 154) return null;
  const url = new URL(heartRailsUrl);
  url.searchParams.set("method", "searchByGeoLocation");
  // Match the precision of Vistink's location endpoint for municipality lookup.
  url.searchParams.set("x", (Math.round(longitude * 1000) / 1000).toFixed(3));
  url.searchParams.set("y", (Math.round(latitude * 1000) / 1000).toFixed(3));
  try {
    const response = await fetcher(url, { headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3000), redirect: "manual" });
    if (!response.ok) return null;
    const length = Number(response.headers.get("Content-Length"));
    if (Number.isFinite(length) && length > 64 * 1024) return null;
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > 64 * 1024) return null;
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || !isRecord(value.response) || !Array.isArray(value.response.location)) return null;
    let nearest: JapaneseLocality | null = null;
    let distanceLimit = 30_000;
    for (const item of value.response.location) {
      if (!isRecord(item) || typeof item.prefecture !== "string" || !prefectures.includes(item.prefecture) ||
          !safeJapaneseName(item.city) || typeof item.distance !== "number" ||
          !Number.isFinite(item.distance) || item.distance < 0 || item.distance >= distanceLimit) continue;
      nearest = { prefecture: item.prefecture, city: item.city.trim() };
      distanceLimit = item.distance;
    }
    return nearest;
  } catch {
    return null;
  }
}

/** Resolve a municipality against the official JMA area hierarchy. */
export async function resolveJmaArea(label: string | null, fetcher: typeof fetch = fetch,
                                     prefecture?: string): Promise<JmaArea | null> {
  if (!label) return null;
  const hierarchy = await loadHierarchy(fetcher);
  if (!hierarchy) return null;

  const localityKeys = [label, ...label.split(/[,，、\s]+/u)].map(normalizeLocality).filter(Boolean);
  const matches = new Map<string, JmaArea>();
  for (const [areaCode, area] of Object.entries(hierarchy.class20s)) {
    if (prefecture && prefectures[Number(areaCode.slice(0, 2)) - 1] !== prefecture) continue;
    const parent15 = area.parent ? hierarchy.class15s[area.parent] : undefined;
    const class10Code = parent15?.parent;
    const forecastArea = class10Code ? hierarchy.class10s[class10Code] : undefined;
    const officeCode = forecastArea?.parent;
    if (!forecastArea || !officeCode || !hierarchy.offices[officeCode]) continue;
    const candidates = [area.name, area.enName]
      .filter((name): name is string => typeof name === "string")
      .map(normalizeLocality).filter(Boolean);
    if (!localityKeys.some((key) => candidates.includes(key))) continue;
    const locality = prefecture ? area.name.trim() : area.enName?.trim() || area.name.trim();
    matches.set(class10Code!, { officeCode, forecastAreaCode: class10Code!, locality });
  }
  return matches.size === 1 ? [...matches.values()][0]! : null;
}

export async function jmaAreaForCodes(
  officeCode: string,
  forecastAreaCode: string,
  fetcher: typeof fetch = fetch,
): Promise<JmaArea | null> {
  if (!/^\d{6}$/.test(officeCode) || !/^\d{6}$/.test(forecastAreaCode)) return null;
  const hierarchy = await loadHierarchy(fetcher);
  if (!hierarchy) return null;
  const forecastArea = hierarchy.class10s[forecastAreaCode];
  if (!forecastArea || forecastArea.parent !== officeCode || !hierarchy.offices[officeCode]) return null;
  return {
    officeCode,
    forecastAreaCode,
    locality: forecastArea.enName?.trim() || forecastArea.name.trim(),
  };
}

export function normalizeLocality(value: string): string {
  return value.toLocaleLowerCase("en-US")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/(?:city|ward|town|village|shi|ku|machi|cho|mura)$/u, "");
}

async function loadHierarchy(fetcher: typeof fetch): Promise<JmaHierarchy | null> {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const key = new Request(areaHierarchyCacheUrl);
  if (cache) {
    try {
      const existing = await cache.match(key);
      if (existing) return parseHierarchy(await existing.text());
    } catch {
      // Fetch the public static hierarchy if the edge cache is unavailable.
    }
  }
  try {
    const response = await fetcher(areaHierarchyUrl, { headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000), redirect: "manual" });
    if (!response.ok) return null;
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxAreaBytes) return null;
    const hierarchy = parseHierarchy(text);
    if (hierarchy && cache) {
      try {
        await cache.put(key, new Response(text, {
          headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${areaCacheSeconds}` },
        }));
      } catch {
        // Static area data can be downloaded again when needed.
      }
    }
    return hierarchy;
  } catch {
    return null;
  }
}

function parseHierarchy(text: string): JmaHierarchy | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || !isRecord(value.offices) || !isRecord(value.class10s) ||
        !isRecord(value.class15s) || !isRecord(value.class20s)) return null;
    return value as unknown as JmaHierarchy;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeJapaneseName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶー・]+[市区町村]$/u.test(value.trim());
}
