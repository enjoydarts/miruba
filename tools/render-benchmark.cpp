// Measure RGB565 color generation only, excluding LCD I/O and glyph drawing.
#include "../firmware/MirubaTab5/src/RenderQuality.hpp"
#include <chrono>
#include <cstdio>
#include <vector>

using namespace miruba::render;

int main() {
  constexpr int width = 629, iterations = 20;
  const std::vector<Stop> stops{{0, {0.15f, 0.32f, 0.47f}}, {1, {0.07f, 0.13f, 0.22f}}};
  for (int height : {133, 213}) {
    std::vector<uint16_t> reference(width * height), optimized(width * height);
    auto start = std::chrono::steady_clock::now();
    for (int i = 0; i < iterations; ++i) {
      for (int y = 0; y < height; ++y)
        for (int x = 0; x < width; ++x)
          reference[y * width + x] = rgb565(sample(stops, float(y) / (height - 1)), x + 60, y + 419);
    }
    auto elapsed = std::chrono::steady_clock::now() - start;
    const double referenceMs = std::chrono::duration<double, std::milli>(elapsed).count() / iterations;
    start = std::chrono::steady_clock::now();
    for (int i = 0; i < iterations; ++i) {
      for (int y = 0; y < height; ++y) {
        const auto color = sample(stops, float(y) / (height - 1));
        uint16_t phases[4];
        for (int x = 0; x < 4; ++x) phases[x] = rgb565(color, x + 60, y + 419);
        for (int x = 0; x < width; ++x) optimized[y * width + x] = phases[x & 3];
      }
    }
    elapsed = std::chrono::steady_clock::now() - start;
    const double optimizedMs = std::chrono::duration<double, std::milli>(elapsed).count() / iterations;
    if (reference != optimized) return 1;
    std::printf("%dx%d: per-pixel %.3f ms, row phases %.3f ms, identical RGB565 output\n",
                width, height, referenceMs, optimizedMs);
  }
}
