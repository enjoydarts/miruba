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
  const trafficEnabled = live && process.env.TRAFFIC_ENABLED === "true";
  const trafficLocationMode = process.env.TRAFFIC_LOCATION_MODE ?? "nearby";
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
        WEATHER_DEVICE_IDS: live && process.env.WEATHER_DEVICE_IDS
          ? bindings.text(process.env.WEATHER_DEVICE_IDS) : undefined,
        VISTINK_LOCATION_ORIGIN: live && process.env.VISTINK_LOCATION_ORIGIN
          ? bindings.text(process.env.VISTINK_LOCATION_ORIGIN) : undefined,
        VISTINK_LOCATION_READ_TOKEN: live && process.env.VISTINK_LOCATION_ORIGIN &&
          (process.env.WEATHER_DEVICE_ID || process.env.WEATHER_DEVICE_IDS ||
            (trafficEnabled && trafficLocationMode === "nearby" &&
              (process.env.TRAFFIC_DEVICE_ID || process.env.TRAFFIC_DEVICE_IDS)))
          ? bindings.secret() : undefined,
        JMA_OFFICE_CODE: live && process.env.JMA_OFFICE_CODE
          ? bindings.text(process.env.JMA_OFFICE_CODE) : undefined,
        JMA_AREA_CODE: live && process.env.JMA_AREA_CODE
          ? bindings.text(process.env.JMA_AREA_CODE) : undefined,
        TRAFFIC_ENABLED: bindings.text(String(trafficEnabled)),
        TRAFFIC_LICENSE_CONFIRMED: bindings.text(String(live && process.env.TRAFFIC_LICENSE_CONFIRMED === "true")),
        TRAFFIC_DEVICE_ID: bindings.text(live ? process.env.TRAFFIC_DEVICE_ID ?? "" : ""),
        TRAFFIC_DEVICE_IDS: live && process.env.TRAFFIC_DEVICE_IDS
          ? bindings.text(process.env.TRAFFIC_DEVICE_IDS) : undefined,
        TOMTOM_API_KEY: trafficEnabled ? bindings.secret() : undefined,
        TRAFFIC_ATTRIBUTION: bindings.text(live ? process.env.TRAFFIC_ATTRIBUTION ?? "" : ""),
        TRAFFIC_ROUTE_INTERVAL_S: bindings.text(live ? process.env.TRAFFIC_ROUTE_INTERVAL_S ?? "900" : "900"),
        TRAFFIC_INCIDENTS_ENABLED: bindings.text(String(live && process.env.TRAFFIC_INCIDENTS_ENABLED === "true")),
        TRAFFIC_INCIDENT_INTERVAL_S: bindings.text(live ? process.env.TRAFFIC_INCIDENT_INTERVAL_S ?? "1800" : "1800"),
        TRAFFIC_INCIDENT_15M_CONFIRMED: bindings.text(String(live && process.env.TRAFFIC_INCIDENT_15M_CONFIRMED === "true")),
        TRAFFIC_ROUTING_MONTHLY_LIMIT: bindings.text(live ? process.env.TRAFFIC_ROUTING_MONTHLY_LIMIT ?? "0" : "0"),
        TRAFFIC_INCIDENT_MONTHLY_LIMIT: bindings.text(live ? process.env.TRAFFIC_INCIDENT_MONTHLY_LIMIT ?? "0" : "0"),
        TRAFFIC_PROFILE: bindings.text(process.env.TRAFFIC_PROFILE ?? "kanto"),
        TRAFFIC_DISPLAY_MAX_AGE_S: bindings.text(live ? process.env.TRAFFIC_DISPLAY_MAX_AGE_S ?? "" : ""),
        TRAFFIC_KEEP_LAST_DISPLAY: bindings.text(String(live && process.env.TRAFFIC_KEEP_LAST_DISPLAY === "true")),
        TRAFFIC_REPLAY: bindings.text(process.env.TRAFFIC_REPLAY ?? "mixed"),
        TRAFFIC_LOCATION_MODE: bindings.text(trafficLocationMode),
        TRAFFIC_NEARBY_RADIUS_KM: bindings.text(process.env.TRAFFIC_NEARBY_RADIUS_KM ?? "30"),
        TRAFFIC_LOCATION_MAX_AGE_S: bindings.text(process.env.TRAFFIC_LOCATION_MAX_AGE_S ?? "0"),
      },
    },
  };
});
