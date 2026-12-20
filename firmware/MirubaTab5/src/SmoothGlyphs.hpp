#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include "SmoothFontData.hpp"

namespace miruba::smoothfont {

// The atlas stores the rasterized masks in flash. Cache the resolved glyphs
// in a fixed-size table so repeated prices and labels avoid binary searches.
class GlyphCache {
  struct Entry {
    uint32_t key = 0;
    const data::Glyph* glyph = nullptr;
  };
  Entry entries_[64]{};
  uint32_t hits_ = 0, misses_ = 0;

 public:
  const data::Glyph* find(unsigned size, uint16_t cp) {
    const uint32_t key = (size << 16) | cp;
    auto& entry = entries_[(cp * 31u + size * 17u) % 64];
    if (entry.key == key) {
      ++hits_;
      return entry.glyph;
    }
    ++misses_;
    const auto* end = data::glyphs + sizeof(data::glyphs) / sizeof(data::glyphs[0]);
    const auto* candidate = std::lower_bound(data::glyphs, end, key,
      [](const data::Glyph& glyph, uint32_t value) { return (uint32_t(glyph.size) << 16 | glyph.cp) < value; });
    entry = {key, candidate != end && candidate->size == size && candidate->cp == cp ? candidate : nullptr};
    return entry.glyph;
  }
  uint32_t hits() const { return hits_; }
  uint32_t misses() const { return misses_; }
};

// Runs are bounded to sixteen pixels and terminate at row boundaries.
class GlyphRows {
  const data::Glyph& glyph_;
  const uint8_t* cursor_;
  const uint8_t* end_;

 public:
  explicit GlyphRows(const data::Glyph& glyph)
      : glyph_(glyph), cursor_(data::coverage + glyph.offset), end_(cursor_ + glyph.length) {}
  bool next(uint8_t* row) {
    unsigned x = 0;
    while (x < glyph_.width && cursor_ < end_) {
      const uint8_t packed = *cursor_++;
      const unsigned count = (packed >> 4) + 1;
      if (count > glyph_.width - x) return false;
      std::fill_n(row + x, count, packed & 15);
      x += count;
    }
    return x == glyph_.width;
  }
  bool finished() const { return cursor_ == end_; }
};

// Decoded small-glyph masks are reusable across text colors and positions.
// Large price glyphs stream rows from flash to keep the RAM budget bounded.
class MaskCache {
  static constexpr unsigned side = 24;
  struct Entry {
    const data::Glyph* glyph = nullptr;
    uint8_t alpha[side * side]{};
  };
  Entry entries_[8]{};
  uint32_t hits_ = 0, misses_ = 0;

 public:
  const uint8_t* find(const data::Glyph& glyph) {
    if (glyph.width > side || glyph.height > side) return nullptr;
    auto& entry = entries_[(glyph.cp * 31u + glyph.size) % 8];
    if (entry.glyph == &glyph) {
      ++hits_;
      return entry.alpha;
    }
    ++misses_;
    GlyphRows rows(glyph);
    entry.glyph = nullptr;
    for (unsigned y = 0; y < glyph.height; ++y)
      if (!rows.next(entry.alpha + y * glyph.width)) return nullptr;
    entry.glyph = &glyph;
    return entry.alpha;
  }
  uint32_t hits() const { return hits_; }
  uint32_t misses() const { return misses_; }
};

// UTF-8 BMP characters are sufficient for this atlas. Reject unsupported or
// malformed text before drawing so the original font can handle the string.
inline bool decode(const char* text, uint16_t* result, size_t capacity, size_t& length) {
  length = 0;
  if (!text) return false;
  const auto* p = reinterpret_cast<const unsigned char*>(text);
  while (*p) {
    if (length == capacity) return false;
    uint16_t cp = *p++;
    if (cp >= 0x80) {
      if (cp >= 0xc2 && cp <= 0xdf && (*p & 0xc0) == 0x80) {
        cp = uint16_t((cp & 31) << 6 | (*p++ & 63));
      } else if (cp >= 0xe0 && cp <= 0xef && (*p & 0xc0) == 0x80) {
        const unsigned second = *p++;
        if ((*p & 0xc0) != 0x80) return false;
        cp = uint16_t((cp & 15) << 12 | (second & 63) << 6 | (*p++ & 63));
        if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return false;
      } else return false;
    }
    if (cp < 32) return false;
    result[length++] = cp;
  }
  return length > 0;
}

inline GlyphCache glyphCache;
inline MaskCache maskCache;

}  // namespace miruba::smoothfont
