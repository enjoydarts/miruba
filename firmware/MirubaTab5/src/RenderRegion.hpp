#pragma once

#include <algorithm>
#include <cstdint>

namespace miruba::render {

// D1001 uses a portrait scanout (800x1280) and a rotation-3 logical canvas.
struct PortraitRegion {
  int left = 800, top = 1280, right = 0, bottom = 0;
  bool empty() const { return left >= right || top >= bottom; }
  int width() const { return right - left; }
  int height() const { return bottom - top; }
  void full() { *this = {0, 0, 800, 1280}; }
  void include(int x, int y, int w, int h) {
    if (w <= 0 || h <= 0) return;
    const int x0 = std::clamp(x, 0, 1280);
    const int x1 = std::clamp<int64_t>(int64_t(x) + w, 0, 1280);
    const int y0 = std::clamp(y, 0, 800);
    const int y1 = std::clamp<int64_t>(int64_t(y) + h, 0, 800);
    if (x0 >= x1 || y0 >= y1) return;
    // Four physical pixels per horizontal unit, as required for aligned
    // RGB565 DMA2D bursts. Round outwards so edge pixels are preserved.
    left = std::min(left, y0 & ~3);
    right = std::max(right, (y1 + 3) & ~3);
    top = std::min(top, 1280 - x1);
    bottom = std::max(bottom, 1280 - x0);
  }
};

}  // namespace miruba::render
