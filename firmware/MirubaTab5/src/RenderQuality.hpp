#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace miruba::render {

struct Color {
  float r;
  float g;
  float b;
  float a = 1.0f;
};

using Rgb = Color;
using ColorF = Color;

struct Stop {
  float position;
  Color color;
};

inline float clamp(float value) {
  return std::max(0.0f, std::min(1.0f, value));
}

inline float linearize(float value) {
  value = clamp(value);
  return value <= 0.04045f ? value / 12.92f : std::pow((value + 0.055f) / 1.055f, 2.4f);
}

inline float encode(float value) {
  value = clamp(value);
  return value <= 0.0031308f ? value * 12.92f : 1.055f * std::pow(value, 1.0f / 2.4f) - 0.055f;
}

inline Color sample(const std::vector<Stop>& stops, float position) {
  if (stops.empty()) return {};
  position = clamp(position);
  auto upper = std::upper_bound(stops.begin(), stops.end(), position,
                                [](float p, const Stop& stop) { return p < stop.position; });
  if (upper == stops.begin()) return upper->color;
  if (upper == stops.end()) return stops.back().color;
  const Stop& right = *upper;
  const Stop& left = *(upper - 1);
  const float span = right.position - left.position;
  const float t = span > 0 ? (position - left.position) / span : 0;
  return {encode(linearize(left.color.r) * (1 - t) + linearize(right.color.r) * t),
          encode(linearize(left.color.g) * (1 - t) + linearize(right.color.g) * t),
          encode(linearize(left.color.b) * (1 - t) + linearize(right.color.b) * t),
          clamp(left.color.a * (1 - t) + right.color.a * t)};
}

inline Color interpolate(const std::vector<Stop>& stops, float position) {
  return sample(stops, position);
}

inline uint16_t rgb565(Color color, int x, int y, bool dither = true) {
  static constexpr uint8_t bayer[4][4] = {{0, 8, 2, 10}, {12, 4, 14, 6},
                                           {3, 11, 1, 9}, {15, 7, 13, 5}};
  const float offset = dither ? (float(bayer[y & 3][x & 3]) + 0.5f) / 16.0f - 0.5f : 0;
  const int r = std::clamp(int(std::lround(clamp(color.r) * 31 + offset)), 0, 31);
  const int g = std::clamp(int(std::lround(clamp(color.g) * 63 + offset)), 0, 63);
  const int b = std::clamp(int(std::lround(clamp(color.b) * 31 + offset)), 0, 31);
  return uint16_t((r << 11) | (g << 5) | b);
}

inline uint16_t quantize565(Rgb color, int x, int y, bool dither = true) {
  return rgb565(color, x, y, dither);
}

inline Color over(Color foreground, Color background) {
  const float alpha = clamp(foreground.a);
  const float outAlpha = alpha + clamp(background.a) * (1 - alpha);
  if (outAlpha <= 0) return {0, 0, 0, 0};
  const auto channel = [&](float front, float back) {
    return encode((linearize(front) * alpha + linearize(back) * clamp(background.a) * (1 - alpha)) / outAlpha);
  };
  return {channel(foreground.r, background.r), channel(foreground.g, background.g),
          channel(foreground.b, background.b), outAlpha};
}

inline Color blend(Color foreground, Color background) {
  return over(foreground, background);
}

inline void gradient565(uint16_t* output, int width, int height, const std::vector<Stop>& stops,
                        bool horizontal = false, bool dither = true) {
  if (!output || width <= 0 || height <= 0) return;
  const int length = horizontal ? width : height;
  std::vector<Color> ramp(static_cast<size_t>(length), Color{});
  for (int i = 0; i < length; ++i)
    ramp[size_t(i)] = sample(stops, length == 1 ? 0 : float(i) / float(length - 1));
  for (int y = 0; y < height; ++y)
    for (int x = 0; x < width; ++x)
      output[size_t(y) * size_t(width) + size_t(x)] = rgb565(ramp[size_t(horizontal ? x : y)], x, y, dither);
}

}  // namespace miruba::render
