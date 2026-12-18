#include "../firmware/shared/Traffic.hpp"

#include <iostream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
  if (argc != 2) return 2;
  const std::string body(std::istreambuf_iterator<char>(std::cin), {});
  if (body.size() > 4u * 1024u * 1024u) return 1;
  const std::string kind = argv[1];
  if (kind == "routes") {
    tab5::TrafficSnapshot snapshot{};
    return tab5::decodeTraffic(body.data(), body.size(), snapshot) ? 0 : 1;
  }
  if (kind == "incidents") {
    tab5::TrafficIncidentSnapshot snapshot{};
    return tab5::decodeTrafficIncidents(body.data(), body.size(), snapshot) ? 0 : 1;
  }
  if (kind == "nearby") {
    tab5::TrafficIncidentSnapshot snapshot{};
    return tab5::decodeNearbyTraffic(body.data(), body.size(), snapshot) ? 0 : 1;
  }
  if (kind == "nearby-full") {
    tab5::TrafficFullSnapshot snapshot{};
    return tab5::decodeTrafficFull(body.data(), body.size(), snapshot) ? 0 : 1;
  }
  if (kind == "profiles") {
    tab5::TrafficProfiles profiles{};
    return tab5::decodeTrafficProfiles(body.data(), body.size(), profiles) ? 0 : 1;
  }
  return 2;
}
