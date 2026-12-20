#pragma once

#include <M5GFX.h>
#include "RenderQuality.hpp"
#include "SmoothGlyphs.hpp"

namespace miruba::smoothfont {

inline int nominalSize(const lgfx::IFont* font) {
  if (font == &fonts::lgfxJapanGothic_16) return 16;
  if (font == &fonts::lgfxJapanGothic_20) return 20;
  if (font == &fonts::lgfxJapanGothic_24) return 24;
  if (font == &fonts::lgfxJapanGothic_28) return 28;
  if (font == &fonts::lgfxJapanGothic_32) return 32;
  if (font == &fonts::lgfxJapanGothic_36) return 36;
  if (font == &fonts::lgfxJapanGothic_40) return 40;
  return 0;
}

inline int glyphCellWidth(const data::Glyph& glyph) {
  return std::max(int(glyph.advance), int(glyph.left) + glyph.width) - std::min(0, int(glyph.left));
}

inline render::Color color888(uint32_t rgb) {
  return {((rgb >> 16) & 255) / 255.0f, ((rgb >> 8) & 255) / 255.0f, (rgb & 255) / 255.0f};
}

// Use a native raster size that fits the existing column. All constraints
// are checked before touching the display, including UTF-8 and glyph coverage.
inline bool drawFitted(lgfx::LGFXBase& d, const char* text, int x, int y,
                       int width, float preferred, int& advance, bool exactSize = false) {
  const int nominal = nominalSize(d.getFont());
  const auto style = d.getTextStyle();
  if (nominal == 0 || width <= 0 || preferred <= 0 || style.padding_x != 0 ||
      style.fore_rgb888 == style.back_rgb888 || !style.utf8) return false;
  uint16_t codepoints[96];
  size_t length = 0;
  if (!decode(text, codepoints, 96, length)) return false;
  const int measured = d.textWidth(text);
  const float scale = std::min(preferred, float(width) / std::max(1, measured));
  const int target = std::min(104, int(nominal * scale));
  const int sizeMin = exactSize ? target : std::max(12, target * 4 / 5);
  const data::Glyph* glyphs[96];
  int chosen = 0, textWidth = 0, ascent = 0, descent = 0;
  for (int size = target & ~1; size >= sizeMin; size -= 2) {
    int sum = 0, top = 0, bottom = 0;
    bool valid = true;
    for (size_t i = 0; i < length; ++i) {
      const auto* glyph = glyphCache.find(size, codepoints[i]);
      if (!glyph || glyph->width > 104) {
        valid = false;
        break;
      }
      glyphs[i] = glyph;
      sum += glyphCellWidth(*glyph);
      top = std::max(top, -int(glyph->top));
      bottom = std::max(bottom, int(glyph->top) + glyph->height);
    }
    if (valid && sum <= width) {
      chosen = size; textWidth = sum; ascent = top; descent = bottom;
      break;
    }
  }
  if (chosen == 0) return false;
  lgfx::FontMetrics metrics{};
  d.getFont()->getDefaultMetric(&metrics);
  const int cellHeight = int(metrics.height * scale);
  const int baseline = std::clamp(int(metrics.baseline * scale), ascent, std::max(ascent, cellHeight - descent));
  if (ascent + descent > cellHeight) return false;
  if (style.datum & lgfx::textdatum_t::top_center) x -= textWidth / 2;
  else if (style.datum & lgfx::textdatum_t::top_right) x -= textWidth;
  if (style.datum & lgfx::textdatum_t::middle_left) y -= cellHeight / 2;
  else if (style.datum & lgfx::textdatum_t::bottom_left) y -= cellHeight;
  else if (style.datum & lgfx::textdatum_t::baseline_left) y -= baseline;

  // Reuse the last opaque palette across consecutive labels of the same
  // style. Text edges use linear-light blending without color dithering.
  struct Palette {
    uint32_t fore = 0, back = 0;
    bool valid = false;
    lgfx::rgb565_t colors[16];
  };
  static Palette palette;
  if (!palette.valid || palette.fore != style.fore_rgb888 || palette.back != style.back_rgb888) {
    palette.fore = style.fore_rgb888;
    palette.back = style.back_rgb888;
    palette.valid = true;
    const auto background = color888(style.back_rgb888);
    auto foreground = color888(style.fore_rgb888);
    for (int i = 0; i < 16; ++i) {
      foreground.a = i / 15.0f;
      palette.colors[i] = render::rgb565(render::over(foreground, background), 0, 0, false);
    }
  }
  d.startWrite();
  d.fillRect(x, y, textWidth, cellHeight, palette.colors[0]);
  lgfx::rgb565_t row[104];
  uint8_t alpha[104];
  for (size_t i = 0; i < length; ++i) {
    const auto& glyph = *glyphs[i];
    GlyphRows rows(glyph);
    const auto* cached = maskCache.find(glyph);
    for (unsigned gy = 0; gy < glyph.height; ++gy) {
      if (!cached && !rows.next(alpha)) break;
      const auto* coverageRow = cached ? cached + gy * glyph.width : alpha;
      for (unsigned gx = 0; gx < glyph.width; ++gx) row[gx] = palette.colors[coverageRow[gx]];
      if (glyph.width) d.pushImage(x + std::max(0, int(glyph.left)), y + baseline + glyph.top + int(gy), glyph.width, 1, row);
    }
    x += glyphCellWidth(glyph);
  }
  d.endWrite();
  advance = textWidth;
  return true;
}

inline int drawNative(lgfx::LGFXBase& d, const char* text, int x, int y) {
  if (!text) return 0;
  int advance = 0;
  if (d.getTextSizeX() == 1 && d.getTextSizeY() == 1 &&
      drawFitted(d, text, x, y, d.textWidth(text), 1, advance, true)) return advance;
  return d.drawString(text, x, y);
}

}  // namespace miruba::smoothfont
