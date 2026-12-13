import { parseJQuantsBars, parsePreservingNumbers } from "./market.ts";
import { fetchJQuantsBody } from "./upstream.ts";

export async function searchJapaneseTicker(code: string, key: string, fetcher: typeof fetch = fetch,
  clock: () => number = Date.now): Promise<{ ticker: string; name: string }[]> {
  if (!/^\d[A-Z0-9]{3}$/.test(code)) return [];
  const params = new URLSearchParams({ code });
  const payload = parsePreservingNumbers(await fetchJQuantsBody("/equities/master", params, key, fetcher, clock));
  if (!payload || typeof payload !== "object" || !("data" in payload) || !Array.isArray(payload.data)) {
    throw new Error("Invalid J-Quants issue master");
  }
  const issue = payload.data.find((item: unknown) => item && typeof item === "object" &&
    "Code" in item && (item.Code === code || item.Code === code + "0"));
  const name = [issue?.CoName, issue?.CoNameEn]
    .find((value) => typeof value === "string" && value.trim())?.trim();
  return name ? [{ ticker: `${code}.TSE`, name }] : [];
}

export async function fetchJapaneseFavoritePage(ticker: string, from: string, to: string, page: string, key: string,
  fetcher: typeof fetch = fetch, clock: () => number = Date.now): Promise<{ bars: { day: string; closeE4: number }[]; next: string }> {
  const code = /^(\d[A-Z0-9]{3})\.TSE$/.exec(ticker)?.[1];
  if (!code || from > to || page.length > 2000) throw new Error("Invalid J-Quants favorite request");
  const params = new URLSearchParams({ code, from: from.replaceAll("-", ""), to: to.replaceAll("-", "") });
  if (page) params.set("pagination_key", page);
  const payload = await fetchJQuantsBody("/equities/bars/daily", params, key, fetcher, clock);
  const { bars, paginationKey } = parseJQuantsBars(payload);
  return { bars, next: paginationKey };
}
