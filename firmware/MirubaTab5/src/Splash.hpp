#pragma once

#include <M5Unified.h>

namespace miruba {

// Native, self-contained Miruba mark for the Tab5's 1280x720 display.
inline void drawSplash(lgfx::LGFXBase& display, bool recoveringNetwork) {
  constexpr uint16_t background = 0x08A4;  // #091523
  constexpr uint16_t white = 0xF7BF;       // #F0F5FF
  constexpr uint16_t green = 0x6736;       // #64E4B6
  constexpr uint16_t muted = 0xA5B9;       // #A4B6CC
  constexpr uint16_t line = 0x2A0B;        // #2B425B

  display.fillScreen(background);
  display.setTextDatum(lgfx::textdatum_t::middle_center);

  // The rising bars form a compact market mark used with the wordmark.
  const int centerX = display.width() / 2;
  const int markY = 235;
  display.drawRoundRect(centerX - 68, markY - 42, 34, 84, 8, green);
  display.fillRoundRect(centerX - 17, markY - 72, 34, 114, 8, green);
  display.drawRoundRect(centerX + 34, markY - 112, 34, 154, 8, green);
  display.drawLine(centerX - 82, markY + 56, centerX + 82, markY + 56, line);

  display.setFont(&fonts::lgfxJapanGothic_40);
  display.setTextColor(white, background);
  display.drawString("MIRUBA", centerX, 365);

  display.setFont(&fonts::lgfxJapanGothic_24);
  display.setTextColor(muted, background);
  display.drawString(recoveringNetwork ? "通信を復旧中" : "起動中", centerX, 435);
  display.setTextDatum(lgfx::textdatum_t::top_left);
}

}  // namespace miruba
