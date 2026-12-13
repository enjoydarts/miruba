#pragma once

#include "generated/Board.hpp"

#include <algorithm>
#include <cstring>

namespace miruba {

struct FavoriteItem {
  char ticker[32]{};
  char name[64]{};
};

struct FavoritesData {
  // Four pages hold the initial watchlist and room for user additions.
  FavoriteItem items[32]{};
  uint8_t count = 0;
};

inline void copyUtf8(char* target, size_t capacity, const char* source) {
  if (!capacity) return;
  size_t length = std::strlen(source);
  size_t count = std::min(length, capacity - 1);
  while (count && (static_cast<unsigned char>(source[count]) & 0xC0) == 0x80)
    --count;
  std::memcpy(target, source, count);
  target[count] = 0;
}

inline bool parseFavorites(const char* data, size_t size, FavoritesData& result) {
  using namespace tab5::detail;
  Json root;
  Parser parser(data, size);
  if (!parser.parse(root) || !exactKeys(root, {"items"}))
    return false;
  const auto* items = root.get("items");
  if (!items || items->type != Json::Array || items->array.size() > 32)
    return false;
  FavoritesData parsed;
  for (const auto& item : items->array) {
    const char* ticker;
    const char* name;
    if (!exactKeys(item, {"ticker", "name"}) || !text(item.get("ticker"), ticker) ||
        !text(item.get("name"), name) || !*ticker || std::strlen(ticker) >= sizeof(parsed.items[0].ticker) ||
        !*name)
      return false;
    for (const char* c = ticker; *c; ++c)
      if (!( (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') ||
             *c == '.' || *c == '-' || *c == '^' || *c == '_'))
        return false;
    for (uint8_t i = 0; i < parsed.count; ++i)
      if (std::strcmp(parsed.items[i].ticker, ticker) == 0)
        return false;
    std::strncpy(parsed.items[parsed.count].ticker, ticker, sizeof(parsed.items[0].ticker) - 1);
    copyUtf8(parsed.items[parsed.count].name, sizeof(parsed.items[0].name), name);
    ++parsed.count;
  }
  result = parsed;
  return true;
}

inline bool parseFavoriteQuote(const char* data, size_t size, const char* expectedTicker,
                               bool replay, int64_t now, char* name, size_t nameSize,
                               tab5::Quote& quote) {
  using namespace tab5::detail;
  Json root;
  Parser parser(data, size);
  const char* ticker;
  const char* label;
  if (!parser.parse(root) || !exactKeys(root, {"ticker", "name", "quote"}) ||
      !text(root.get("ticker"), ticker) || !text(root.get("name"), label) ||
      std::strcmp(ticker, expectedTicker) != 0 || !*label)
    return false;
  tab5::Quote parsed;
  if (!parseQuote(*root.get("quote"), parsed, replay, now, true) || !parsed.custom ||
      std::strcmp(parsed.ticker, expectedTicker) != 0)
    return false;
  copyUtf8(name, nameSize, label);
  quote = parsed;
  return true;
}

}  // namespace miruba
