#include "../firmware/MirubaTab5/src/SmoothGlyphs.hpp"
#include <cassert>

int main() {
  using namespace miruba::smoothfont;
  GlyphCache cache;
  const auto* glyph = cache.find(20, '8');
  assert(glyph && glyph->size == 20 && glyph->advance > 0);
  assert(cache.find(20, '8') == glyph && cache.hits() == 1 && cache.misses() == 1);
  bool smooth = false, opaque = false;
  GlyphRows rows(*glyph);
  uint8_t row[128];
  for (unsigned y = 0; y < glyph->height; ++y) {
    assert(rows.next(row));
    for (unsigned x = 0; x < glyph->width; ++x) {
      const auto alpha = row[x];
      smooth |= alpha > 0 && alpha < 15;
      opaque |= alpha == 15;
    }
  }
  assert(smooth && opaque && rows.finished());
  assert(cache.find(104, '8')->height > glyph->height);
  MaskCache masks;
  const auto* mask = masks.find(*glyph);
  assert(mask && masks.find(*glyph) == mask && masks.hits() == 1 && masks.misses() == 1);
  assert(!masks.find(*cache.find(104, '8')));
  assert(cache.find(16, 0x65e5));  // 日
  assert(!cache.find(20, 0xffff));
  assert(!cache.find(20, 0xffff));
  uint16_t chars[8];
  size_t length = 0;
  assert(decode("日12.3", chars, 8, length) && length == 5 && chars[0] == 0x65e5);
  assert(!decode("\xe3\x81", chars, 8, length));
  assert(!decode("\xf0\x9f\x98\x80", chars, 8, length));
  assert(!decode("123", chars, 2, length));
  uint32_t key = 0;
  for (const auto& item : data::glyphs) {
    uint32_t next = (uint32_t(item.size) << 16) | item.cp;
    assert(next > key);
    key = next;
    assert(item.offset + item.length <= sizeof(data::coverage));
    GlyphRows glyphRows(item);
    assert(item.width <= sizeof(row));
    for (unsigned y = 0; y < item.height; ++y) assert(glyphRows.next(row));
    assert(glyphRows.finished());
  }
}
