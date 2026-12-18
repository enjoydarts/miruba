export type TrafficMode = "live" | "replay";
export type TrafficStatus = "ok" | "partial" | "unavailable" | "disabled";
export type TrafficRouteStatus = "ok" | "unavailable" | "route_changed" | "quota" | "disabled" | "error";
export type TrafficRouteMatch = "matched" | "changed" | "unknown";
export type IncidentCategory = "accident" | "congestion" | "roadworks" | "lane_closed" | "road_closed" | "other" | "unknown";

export interface TrafficRouteConfig {
  id: string;
  road_number: string;
  name: string;
  direction: string;
  from: string;
  to: string;
  verified: boolean;
  source: string | null;
  verification: { checked_at: string; road_number_confirmed: boolean; direction_confirmed: boolean } | null;
  corridor: Array<[number, number]>;
  origin: [number, number] | null;
  destination: [number, number] | null;
  waypoints: Array<[number, number]>;
}

export interface TrafficAreaConfig {
  id: string;
  name: string;
  bbox: [number, number, number, number] | null;
  verified: boolean;
  source: string | null;
  verification: { checked_at: string } | null;
}

export interface TrafficProfile {
  id: string;
  name: string;
  routes: TrafficRouteConfig[];
  area: TrafficAreaConfig | null;
}

export interface TrafficRouteItem {
  id: string;
  road_number: string;
  name: string;
  direction: string;
  from: string;
  to: string;
  status: TrafficRouteStatus;
  route_match: TrafficRouteMatch;
  duration_s: number | null;
  delay_s: number | null;
  affected_length_m: number | null;
  incident_speed_kmh: number | null;
  fetched_at: string | null;
}

export interface TrafficRouteSnapshot {
  version: 1;
  source: "tomtom";
  mode: TrafficMode;
  profile_id: string;
  status: TrafficStatus;
  fetched_at: string | null;
  display_until: string | null;
  next_fetch_at: string | null;
  attribution: string | null;
  routes: TrafficRouteItem[];
}

export interface TrafficIncidentItem {
  id: string;
  category: IncidentCategory;
  road_number: string | null;
  from: string | null;
  to: string | null;
  direction: string | null;
  length_m: number | null;
  delay_s: number | null;
  last_report_at: string | null;
}

export interface TrafficIncidentSnapshot {
  version: 1;
  source: "tomtom";
  mode: TrafficMode;
  profile_id: string;
  status: TrafficStatus;
  fetched_at: string | null;
  display_until: string | null;
  next_fetch_at: string | null;
  attribution: string | null;
  area_id: string | null;
  area_name: string | null;
  counts: null | { all: number; matched: number; congestion: number; accident: number; road_closed: number };
  items: TrafficIncidentItem[];
  truncated: boolean;
}

export interface TrafficNearbyRoad {
  road_number: string; name: string | null; total: number; congestion: number; accident: number;
  restrictions: number; road_closed: number; max_delay_s: number | null; max_affected_m: number | null;
  item_mask: number;
}

export interface TrafficNearbySnapshot extends TrafficIncidentSnapshot {
  roads: TrafficNearbyRoad[];
  roads_truncated: boolean;
  restriction_count: number | null;
}

export interface TrafficNearbyFullItem extends TrafficIncidentItem { road_indices: number[] }
export interface TrafficNearbyFullSnapshot extends Omit<TrafficNearbySnapshot, "items" | "roads"> {
  items: TrafficNearbyFullItem[];
  roads: Array<Omit<TrafficNearbyRoad, "item_mask">>;
}

export interface TrafficProfilesSnapshot {
  version: 1;
  mode: TrafficMode;
  default_profile_id: string;
  profiles: Array<{ id: string; name: string }>;
}

export type TrafficSnapshot = TrafficRouteSnapshot;
export type TrafficIncidents = TrafficIncidentSnapshot;
