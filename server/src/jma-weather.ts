const jmaOrigin = "https://www.jma.go.jp";
const listUrl = `${jmaOrigin}/bosai/weather_map/data/list.json`;
const cacheTtl = 15 * 60;
const maxListingBytes = 128 * 1024;
const maxPngBytes = 256 * 1024;
const filenamePattern = /^(\d{14})_\d+_Z__C_010000_(\d{14})_MET_CHT_JCIspas_JCP(\d{1,4})x(\d{1,4})_JRjmahp_image\.png$/;

const samplePng = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGSsAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));

export interface JmaChart {
  bytes: Uint8Array;
  observedAt: string;
}

export async function getJmaChart(requestUrl: string, fetcher: typeof fetch = fetch): Promise<JmaChart | null> {
  if (typeof caches !== "undefined") {
    try {
      const cached = await caches.default.match(chartCacheKey(requestUrl));
      if (cached) {
        const observedAt = cached.headers.get("X-JMA-Observed-At");
        const bytes = new Uint8Array(await cached.arrayBuffer());
        if (observedAt && bytes.length <= maxPngBytes && validPng(bytes)) return { bytes, observedAt };
      }
    } catch { /* Treat cache failures as misses. */ }
  }
  try {
    const listing = await boundedFetch(new URL(listUrl), "application/json", maxListingBytes, fetcher);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(listing));
    if (!record(value) || !record(value.near_monochrome) || !Array.isArray(value.near_monochrome.now) ||
        value.near_monochrome.now.length > 128) return null;
    let latest: { name: string; observed: string; width: number; height: number } | null = null;
    for (const raw of value.near_monochrome.now) {
      if (typeof raw !== "string") continue;
      const match = filenamePattern.exec(raw);
      if (!match) continue;
      const [, issued, observed, widthText, heightText] = match;
      const observedAt = compactTimestamp(observed);
      if (!compactTimestamp(issued) || !observedAt) continue;
      const width = Number(widthText), height = Number(heightText);
      if (width < 1 || height < 1 || width > 1024 || height > 1024) continue;
      if (!latest || observedAt > latest.observed) latest = { name: raw, observed: observedAt, width, height };
    }
    if (!latest) return null;
    const bytes = await boundedFetch(new URL(`/bosai/weather_map/data/png/${latest.name}`, jmaOrigin), "image/png", maxPngBytes, fetcher);
    if (!pngMatches(bytes, latest.width, latest.height)) return null;
    const result = { bytes, observedAt: latest.observed };
    if (typeof caches !== "undefined") {
      try {
        await caches.default.put(chartCacheKey(requestUrl), new Response(bytes, { headers: {
          "Content-Type": "image/png", "Content-Length": String(bytes.byteLength),
          "X-JMA-Observed-At": latest.observed, "Cache-Control": `public, max-age=${cacheTtl}`,
        } }));
      } catch { /* Cache is an optimization. */ }
    }
    return result;
  } catch { return null; }
}

export function replayJmaChart(): JmaChart {
  return { bytes: samplePng.slice(), observedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") };
}

function chartCacheKey(requestUrl: string) {
  return new Request(new URL("/__internal/weather/jma-chart/v1", requestUrl));
}

async function boundedFetch(url: URL, type: string, maximum: number, fetcher: typeof fetch) {
  const response = await fetcher(url, { headers: { Accept: type }, redirect: "manual", signal: AbortSignal.timeout(6000) });
  const contentLength = response.headers.get("Content-Length");
  if (response.status !== 200 || response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== type ||
      (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > maximum)) || !response.body) {
    await response.body?.cancel();
    throw new Error("Invalid JMA response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximum) { await reader.cancel(); throw new Error("JMA response too large"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function pngDimensions(bytes: Uint8Array) {
  if (bytes.length < 45 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71 ||
      bytes[4] !== 13 || bytes[5] !== 10 || bytes[6] !== 26 || bytes[7] !== 10 ||
      String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function validPng(bytes: Uint8Array) {
  const size = pngDimensions(bytes);
  if (!size || size.width < 1 || size.height < 1 || size.width > 1024 || size.height > 1024) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let imageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    offset += length + 12;
    if (offset > bytes.length) return false;
    if (type === "IDAT" && length > 0) imageData = true;
    if (type === "IEND") return imageData && length === 0 && offset === bytes.length;
  }
  return false;
}

function pngMatches(bytes: Uint8Array, width: number, height: number) {
  const size = pngDimensions(bytes);
  return validPng(bytes) && size?.width === width && size.height === height;
}

function compactTimestamp(value: string): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19).replace(/[-:T]/g, "") !== value) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function record(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
