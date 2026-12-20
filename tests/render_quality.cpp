#include "../firmware/MirubaTab5/src/RenderQuality.hpp"
#include "../firmware/MirubaTab5/src/RenderRegion.hpp"
#include <cassert>
#include <vector>

int main() {
  using namespace miruba::render;
  const std::vector<Stop> stops{{0, {0, 0, 0, 1}}, {1, {1, 1, 1, 1}}};
  const Color middle = sample(stops, 0.5f);
  assert(middle.r > 0.7f && middle.r < 0.75f);
  assert(rgb565({0, 0, 0, 1}, 2, 2, false) == 0);
  assert(rgb565({1, 1, 1, 1}, 0, 0, false) == 0xffff);
  assert(rgb565({0.5f, 0.5f, 0.5f, 1}, 0, 0) != rgb565({0.5f, 0.5f, 0.5f, 1}, 1, 0));
  const Color blended = over({1, 0, 0, 0.5f}, {0, 0, 1, 1});
  assert(blended.a == 1 && blended.r > 0.7f && blended.b > 0.7f);
  uint16_t pixels[8]{};
  gradient565(pixels, 2, 4, stops);
  assert(pixels[0] == 0 && pixels[6] == 0xffff);
  PortraitRegion dirty;
  assert(dirty.empty());
  dirty.include(20, 8, 222, 46);
  assert(dirty.left == 8 && dirty.right == 56 && dirty.top == 1038 && dirty.bottom == 1260);
  dirty.include(258, 60, 125, 26);
  assert(dirty.left == 8 && dirty.right == 88 && dirty.top == 897 && dirty.bottom == 1260);
  dirty.full();
  dirty.include(1, 1, 1, 1);
  assert(dirty.width() == 800 && dirty.height() == 1280);
  dirty = {};
  dirty.include(-10, 797, 20, 10);
  assert(dirty.left == 796 && dirty.right == 800 && dirty.top == 1270 && dirty.bottom == 1280);
  dirty = {};
  dirty.include(1280, 0, 10, 20);
  assert(dirty.empty());
}
