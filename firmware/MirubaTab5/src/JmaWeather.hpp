#pragma once

#include "Weather.hpp"

namespace miruba {

struct JmaOverview {
  char area[64]{};
  char issuedAt[21]{};
  int64_t issuedAtEpoch = 0;
  char text[8193]{};
  bool valid = false;
};

inline bool parseJmaOverview(const char* json, size_t size, JmaOverview& result) {
  using namespace tab5::detail;
  Json root;
  Parser parser(json, size);
  int64_t version = 0;
  if (!parser.parse(root) || !exactKeys(root, {"version", "overview"}) ||
      !number(root.get("version"), version) || version != 1) return false;
  const Json* overview = root.get("overview");
  if (!overview) return false;
  if (overview->type == Json::Null) {
    result = JmaOverview{};
    return true;
  }
  const char *area, *issuedAt, *textValue;
  int64_t epoch;
  JmaOverview parsed;
  if (!exactKeys(*overview, {"area", "issued_at", "text"}) ||
      !text(overview->get("area"), area) || !*area ||
      !text(overview->get("issued_at"), issuedAt) || std::strlen(issuedAt) != 20 ||
      !timestamp(issuedAt, epoch) || !text(overview->get("text"), textValue) || !*textValue ||
      std::strlen(textValue) >= sizeof(parsed.text)) return false;
  copyUtf8(parsed.area, sizeof(parsed.area), area);
  std::strncpy(parsed.issuedAt, issuedAt, sizeof(parsed.issuedAt) - 1);
  parsed.issuedAtEpoch = epoch;
  std::strncpy(parsed.text, textValue, sizeof(parsed.text) - 1);
  parsed.valid = true;
  result = parsed;
  return true;
}

}  // namespace miruba
