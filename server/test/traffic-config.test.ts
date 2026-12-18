import { describe, expect, it } from "vitest";
import { loadTrafficConfig, selectTrafficProfile } from "../src/traffic-config.ts";
import sample from "../../config/traffic.json" with { type: "json" };

const validRoute = {
  id: "e1-test", road_number: "E1", name: "東名", direction: "下り", from: "A", to: "B",
  verified: true, source: "operator road survey", verification: {
    checked_at: "2026-12-18T00:00:00Z", road_number_confirmed: true, direction_confirmed: true,
  }, origin: [139.6, 35.5], destination: [138.9, 35.3], corridor: [[139.6, 35.5], [138.9, 35.3]], waypoints: [],
};

describe("traffic config", () => {
  it("loads the independently verified E6 corridor and leaves the remaining candidates unverified", () => {
    const config = loadTrafficConfig(sample);
    expect(config.default_profile_id).toBe("kanto");
    expect(config.profiles[0].routes.filter(route => route.verified)).toMatchObject([
      { id: "e6-up", road_number: "E6", direction: "上り", from: "流山IC", to: "三郷JCT" },
    ]);
    expect(config.profiles[0].routes.filter(route => !route.verified).every(route => route.origin === null)).toBe(true);
  });

  it("requires road and direction evidence plus corridor for verified routes", () => {
    const config = structuredClone(sample) as any;
    config.profiles[0].routes[0] = { ...validRoute, verification: { ...validRoute.verification, road_number_confirmed: false } };
    expect(() => loadTrafficConfig(config)).toThrow();
    config.profiles[0].routes[0] = { ...validRoute, corridor: [] };
    expect(() => loadTrafficConfig(config)).toThrow();
    config.profiles[0].routes[0] = validRoute;
    expect(loadTrafficConfig(config).profiles[0].routes[0].verified).toBe(true);
  });

  it("rejects invalid, non-Japan, reversed, and oversized incident boxes", () => {
    const config = structuredClone(sample) as any;
    config.profiles[0].area = { id: "kanto", name: "関東", verified: true, source: "survey", verification: { checked_at: "2026-12-18T00:00:00Z" }, bbox: [139, 35, 139.5, 35.5] };
    expect(loadTrafficConfig(config).profiles[0].area?.verified).toBe(true);
    for (const bbox of [[139, 36, 140, 35], [100, 35, 101, 36], [130, 20, 150, 45]]) {
      config.profiles[0].area.bbox = bbox;
      expect(() => loadTrafficConfig(config)).toThrow();
    }
  });

  it("selects only known profile ids", () => {
    expect(selectTrafficProfile({}).id).toBe("kanto");
    expect(selectTrafficProfile({ TRAFFIC_PROFILE: "kanto" }).id).toBe("kanto");
    expect(() => selectTrafficProfile({}, "unknown")).toThrow();
  });
});
