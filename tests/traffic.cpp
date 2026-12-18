#include <cassert>
#include <cstring>

#include "../firmware/shared/Traffic.hpp"

int main() {
  const char routes[] = R"({"version":1,"source":"tomtom","mode":"replay","profile_id":"kanto","status":"partial","fetched_at":"2026-12-18T06:30:00Z","display_until":"2026-12-18T06:45:00Z","next_fetch_at":"2026-12-18T06:45:00Z","attribution":"TomTom","routes":[{"id":"e1-down","road_number":"E1","name":"東名高速","direction":"下り","from":"東京IC","to":"御殿場IC","status":"ok","route_match":"matched","duration_s":5880,"delay_s":1440,"affected_length_m":12400,"incident_speed_kmh":null,"fetched_at":"2026-12-18T06:30:00Z"},{"id":"e6-up","road_number":"E6","name":"常磐道","direction":"上り","from":"流山IC","to":"三郷JCT","status":"route_changed","route_match":"changed","duration_s":null,"delay_s":null,"affected_length_m":null,"incident_speed_kmh":null,"fetched_at":null}]})";
  tab5::TrafficSnapshot snapshot;
  assert(tab5::decodeTraffic(routes, sizeof(routes) - 1, snapshot));
  assert(snapshot.valid && snapshot.routeCount == 2 && snapshot.status == tab5::TrafficStatus::Partial);
  assert(snapshot.routes[0].hasDelay && snapshot.routes[0].delayS == 1440);
  assert(snapshot.routes[1].match == tab5::TrafficMatch::Changed && !snapshot.routes[1].hasDuration);
  const char profiles[] = R"({"version":1,"mode":"replay","default_profile_id":"kanto","profiles":[{"id":"kanto","name":"関東"}]})";
  tab5::TrafficProfiles decodedProfiles;
  assert(tab5::decodeTrafficProfiles(profiles, sizeof(profiles) - 1, decodedProfiles));
  assert(decodedProfiles.valid && decodedProfiles.count == 1);
  const char incidents[] = R"({"version":1,"source":"tomtom","mode":"replay","profile_id":"kanto","status":"ok","fetched_at":"2026-12-18T06:30:00Z","display_until":"2026-12-18T07:00:00Z","next_fetch_at":"2026-12-18T07:00:00Z","attribution":null,"area_id":"tokyo","area_name":"東京都","counts":{"all":4,"matched":1,"congestion":1,"accident":0,"road_closed":0},"items":[{"id":"incident-1","category":"road_closed","road_number":"E1","from":"東京IC","to":null,"direction":null,"length_m":0,"delay_s":null,"last_report_at":null}],"truncated":false})";
  tab5::TrafficIncidentSnapshot decodedIncidents;
  assert(tab5::decodeTrafficIncidents(incidents, sizeof(incidents) - 1, decodedIncidents));
  assert(decodedIncidents.count == 1 && decodedIncidents.items[0].category == tab5::TrafficIncidentCategory::RoadClosed);
  assert(decodedIncidents.items[0].hasLength && decodedIncidents.items[0].lengthM == 0);
  assert(!decodedIncidents.items[0].hasDelay && decodedIncidents.hasCounts && decodedIncidents.all == 4);
  auto invalid = snapshot;
  const char tooMany[] = R"({"version":1,"source":"tomtom","mode":"replay","profile_id":"x","status":"ok","fetched_at":null,"display_until":null,"next_fetch_at":null,"attribution":null,"routes":[{},{},{},{},{},{},{}]})";
  assert(!tab5::decodeTraffic(tooMany, sizeof(tooMany) - 1, invalid));
  assert(invalid.routeCount == 2);
  const char badDefault[] = R"({"version":1,"mode":"replay","default_profile_id":"missing","profiles":[{"id":"kanto","name":"関東"}]})";
  assert(!tab5::decodeTrafficProfiles(badDefault, sizeof(badDefault) - 1, decodedProfiles));
  const char expiredLike[] = R"({"version":1,"source":"tomtom","mode":"live","profile_id":"kanto","status":"disabled","fetched_at":null,"display_until":null,"next_fetch_at":null,"attribution":null,"routes":[]})";
  assert(tab5::decodeTraffic(expiredLike, sizeof(expiredLike) - 1, snapshot));
  assert(!snapshot.displayUntil[0] && snapshot.routeCount == 0);
  return 0;
}
