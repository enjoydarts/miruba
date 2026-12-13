import { bindings, defineConfig, triggers } from "cf/config";

const replayId = "00000000-0000-4000-8000-000000000001";
const liveLocalId = "00000000-0000-4000-8000-000000000002";

export default defineConfig(({ mode }) => {
  const live = mode === "live";
  const liveId = process.env.MIRUBA_LIVE_D1_ID;
  const domain = process.env.MIRUBA_CUSTOM_DOMAIN;
  const paused = !live || process.env.MARKET_COLLECTION_PAUSED !== "false";
  const eodUnits = live ? process.env.MARKET_EOD_UNITS_DAY ?? "0" : "0";
  const jqRequests = live ? process.env.MARKET_JQ_REQUESTS_DAY ?? "0" : "0";
  if (domain && (!live || domain !== "api.miruba.app" || !liveId)) {
    throw new Error("Custom Domain requires live mode, api.miruba.app, and an explicit live database ID");
  }
  if (liveId && (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(liveId) ||
                 liveId === replayId || liveId === liveLocalId)) {
    throw new Error("MIRUBA_LIVE_D1_ID must identify the dedicated live database");
  }
  return {
    worker: {
      name: live ? "miruba-live" : "miruba-replay",
      entrypoint: "./src/index.ts",
      compatibilityDate: "2026-12-08",
      workersDev: false,
      previewUrls: false,
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
      domains: domain ? [domain] : [],
      triggers: live ? [triggers.scheduled({ schedule: "* * * * *" })] : [],
      env: {
        DB: bindings.d1({ id: live ? liveId ?? liveLocalId : replayId }),
        MARKET_MODE: bindings.text(live ? "live" : "replay"),
        MARKET_REPLAY: bindings.text(process.env.MARKET_REPLAY ?? "tokyo"),
        MARKET_SCHEDULE: bindings.text(process.env.MARKET_SCHEDULE ?? "daily"),
        MARKET_EXTRA_US: bindings.text(process.env.MARKET_EXTRA_US ?? "false"),
        MARKET_COLLECTION_PAUSED: bindings.text(String(paused)),
        MARKET_EOD_UNITS_DAY: bindings.text(eodUnits),
        MARKET_JQ_REQUESTS_DAY: bindings.text(jqRequests),
        EODHD_API_TOKEN: !paused && Number(eodUnits) > 0 ? bindings.secret() : undefined,
        JQUANTS_API_KEY: !paused && Number(jqRequests) > 0 ? bindings.secret() : undefined,
        WEATHER_DEVICE_ID: live && process.env.WEATHER_DEVICE_ID
          ? bindings.text(process.env.WEATHER_DEVICE_ID) : undefined,
        VISTINK_LOCATION_ORIGIN: live && process.env.VISTINK_LOCATION_ORIGIN
          ? bindings.text(process.env.VISTINK_LOCATION_ORIGIN) : undefined,
        VISTINK_LOCATION_READ_TOKEN: live && process.env.VISTINK_LOCATION_ORIGIN && process.env.WEATHER_DEVICE_ID
          ? bindings.secret() : undefined,
        JMA_OFFICE_CODE: live && process.env.JMA_OFFICE_CODE
          ? bindings.text(process.env.JMA_OFFICE_CODE) : undefined,
        JMA_AREA_CODE: live && process.env.JMA_AREA_CODE
          ? bindings.text(process.env.JMA_AREA_CODE) : undefined,
      },
    },
  };
});
