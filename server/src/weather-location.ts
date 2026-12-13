const areaHierarchyUrl = "https://www.jma.go.jp/bosai/common/const/area.json";
const areaHierarchyCacheUrl = "https://api.miruba.app/__internal/weather/jma-area-hierarchy";
const areaCacheSeconds = 24 * 60 * 60;
const maxAreaBytes = 600 * 1024;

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

/** Resolve a Vistink locality against the official JMA area hierarchy. */
export async function resolveJmaArea(label: string | null, fetcher: typeof fetch = fetch): Promise<JmaArea | null> {
  if (!label) return null;
  const hierarchy = await loadHierarchy(fetcher);
  if (!hierarchy) return null;

  const keys = label.trim().split(/[,，、\s]+/u).map(normalizeLocality).filter(Boolean);
  const matches = new Map<string, JmaArea>();
  for (const [areaCode, area] of Object.entries(hierarchy.class20s)) {
    const parent15 = area.parent ? hierarchy.class15s[area.parent] : undefined;
    const class10Code = parent15?.parent;
    const forecastArea = class10Code ? hierarchy.class10s[class10Code] : undefined;
    const officeCode = forecastArea?.parent;
    if (!forecastArea || !officeCode || !hierarchy.offices[officeCode]) continue;
    const candidates = [area.name, area.enName]
      .filter((name): name is string => typeof name === "string")
      .map(normalizeLocality).filter(Boolean);
    if (!keys.some((key) => candidates.includes(key))) continue;
    const locality = area.enName?.trim() || area.name.trim();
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
