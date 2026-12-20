#pragma once

#include <Arduino.h>
#include "DevicePlatform.hpp"
#include <WiFi.h>
#include <esp_attr.h>
#include <esp_heap_caps.h>
#include <esp_sntp.h>
#include <esp_system.h>
#include <mbedtls/base64.h>
#include <time.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <new>
#include <string>

#include "BoardTransport.hpp"
#include "BoardIcons.hpp"
#include "RenderQuality.hpp"
#include "SmoothText.hpp"
#include "ConfigStore.hpp"
#include "WifiSettings.hpp"
#include "Favorites.hpp"
#include "Weather.hpp"
#include "JmaWeather.hpp"
#include "Splash.hpp"
#include "generated/Board.hpp"
#include "generated/Layout.hpp"
#include "generated/NetworkRecovery.hpp"
#include "generated/Traffic.hpp"
#include "FirmwareVersion.hpp"


namespace miruba {
constexpr uint32_t networkRestartSignature = 0x4D495255u;
static RTC_NOINIT_ATTR uint32_t networkRestartMarker;

constexpr uint16_t bg = 0x08A4;       // #091523
constexpr uint16_t panel = 0x1107;    // #122338
constexpr uint16_t white = 0xF7BF;    // #F0F5FF
constexpr uint16_t muted = 0xA5B9;    // #A4B6CC
constexpr uint16_t green = 0x6736;    // #64E4B6
constexpr uint16_t red = 0xFC8F;      // #FF907F
constexpr uint16_t amber = 0xFE2E;    // #F9C775
constexpr uint16_t blue = 0x8E7F;     // #89CDFF
constexpr uint16_t line = 0x2A0B;     // #2B425B
constexpr uint16_t control = 0x1989;  // #1D334A
constexpr uint16_t selectedControl = 0xBEFE; // #B9DCF7
constexpr tab5::Rect marketNav{248, 10, 104, 46};
constexpr tab5::Rect weatherNav{360, 10, 104, 46};
constexpr tab5::Rect trafficNav{472, 10, 104, 46};
constexpr tab5::Rect trafficRefresh{1020, 104, 220, 54};
constexpr tab5::Rect trafficRoadsButton{60, 424, 548, 92};
constexpr tab5::Rect trafficAllButton{632, 424, 548, 92};
constexpr tab5::Rect trafficBack{40, 640, 216, 64};
constexpr tab5::Rect trafficPrevious{488, 640, 176, 64};
constexpr tab5::Rect trafficNext{848, 640, 176, 64};
constexpr tab5::Rect trafficTile(int index) {
  return {static_cast<int16_t>(60 + index * 386), 210, 366, 154};
}
constexpr tab5::Rect trafficRoadRow(int index) {
  return {60, static_cast<int16_t>(188 + index * 94), 1158, 84};
}

struct NetworkMessage {
  bool hasBoard = false;
  bool clearBoard = false;
  uint32_t configGeneration = 0;
  uint32_t retryAfter = 0;
  tab5::Board board{};
  bool hasFavorites = false;
  bool hasFavoriteSummary = false;
  FavoriteSummaryData favoriteSummary{};
  bool favoriteRequestResult = false;
  uint32_t favoriteGeneration = 0;
  uint8_t favoriteResultType = 0;
  FavoritesData favorites{};
  bool hasFavoriteQuote = false;
  tab5::Quote favoriteQuote{};
  char favoriteName[64]{};
  bool hasWeather = false;
  bool weatherFailed = false;
  WeatherData weather{};
  bool hasJmaOverview = false;
  bool jmaOverviewFailed = false;
  JmaOverview jmaOverview{};
  bool jmaChartReady = false;
  bool jmaChartFailed = false;
  bool hasTrafficIncidents = false;
  bool trafficUnauthorized = false;
  bool trafficRateLimited = false;
  uint32_t trafficRetryAfter = 0;
  uint32_t trafficGeneration = 0;
  std::shared_ptr<const tab5::TrafficFullSnapshot> trafficIncidents;
  uint32_t jmaChartLength = 0;
  char jmaChartObservedAt[21]{};
  char status[32]{};
};

class App {
  enum class WifiWork { Idle, ScanRequested, ScanReady, ScanFailed, JoinRequested, Joined, JoinFailed, Restore };
  enum class FavoriteWork : uint8_t { None, List, Search, Add, Remove, Quote, BackgroundSummary, Weather, JmaOverview, JmaChart, TrafficIncidents };
  enum class FavoritePage : uint8_t { Closed, List, Search, Results, Detail };
  enum class WeatherPage : uint8_t { Current, Hourly, Daily, JmaOverview, JmaChart };

  tab5::Selection selection_;
  tab5::Board board_;
  FavoritesData favorites_{};
  FavoriteSummaryData favoriteSummary_{};
  WeatherData weather_{};
  FavoritesData tickerResults_{};
  tab5::Quote favoriteQuote_{};
  FavoritePage favoritePage_ = FavoritePage::Closed;
  FavoriteWork favoriteWork_ = FavoriteWork::None;
  std::atomic<FavoriteWork> favoriteWorkRequested_{FavoriteWork::None};
  std::atomic<uint32_t> favoriteRequestGeneration_{0};
  std::atomic<bool> favoriteViewingRequested_{false};
  char favoriteTicker_[32]{};
  char favoriteRequestTicker_[33]{};
  char favoriteName_[64]{};
  char favoriteQuery_[24]{};
  char favoriteRequestQuery_[24]{};
  char favoritePrice_[40]{};
  uint8_t favoriteIndex_ = 0;
  uint8_t favoriteListPage_ = 0;
  uint8_t tickerResultsPage_ = 0;
  bool favoriteViewing_ = false;
  bool favoriteDetailFromBoard_ = false;
  bool favoriteQuoteLoading_ = false;
  bool favoriteQuoteFailed_ = false;
  bool weatherMode_ = false;
  bool trafficMode_ = false;
  enum class TrafficPage : uint8_t { Overview, Roads, Incidents };
  TrafficPage trafficPage_ = TrafficPage::Overview;
  int8_t trafficCategoryFilter_ = -1;
  int16_t trafficRoadIndex_ = -1;
  char trafficRoadNumber_[17]{};
  bool weatherOverview_ = true;
  uint32_t trafficGeneration_ = 1;
  uint16_t trafficListPage_ = 0;
  bool trafficIncidentExpired_ = false, trafficIncidentWaiting_ = false;
  uint32_t trafficIncidentExpiresAt_ = 0, trafficIncidentNextFetchAt_ = 0;
  std::shared_ptr<const tab5::TrafficFullSnapshot> trafficIncidents_;
  std::atomic<bool> trafficVisibleRequested_{false};
  WeatherPage weatherPage_ = WeatherPage::Current;
  bool weatherLoaded_ = false;
  bool weatherFailed_ = false;
  bool jmaOverviewLoaded_ = false;
  bool jmaOverviewFailed_ = false;
  bool jmaChartLoaded_ = false;
  bool jmaChartFailed_ = false;
  bool jmaChartDrawOk_ = false;
  bool jmaChartZoomed_ = false;
  int batteryPercent_ = -1;
  bool batteryCharging_ = false;
  uint32_t batterySampledAt_ = 0;
  bool batteryDisplayDirty_ = true;
  uint16_t jmaOverviewPage_ = 0;
  uint8_t* jmaChartBuffers_[2]{};
  std::atomic<uint8_t> jmaChartPublishedSlot_{0};
  size_t jmaChartLength_ = 0;
  char jmaChartObservedAt_[21]{};
  JmaOverview jmaOverview_{};
  std::atomic<bool> weatherVisibleRequested_{false};
  enum class DrawLayout : uint8_t { Unknown, Setup, Diagnostic, Board, Weather, WeatherOverview, WeatherZoom, Traffic, FavoriteModal, FavoriteDetail, Wifi };
  DrawLayout lastDrawLayout_ = DrawLayout::Unknown;
  DevicePlatform platform_;
  bool platformReady_ = false;
  lgfx::LGFX_Sprite clockLayer_;
  char clockDrawn_[20]{};
  lgfx::LGFX_Sprite chartLayer_;
  int64_t chartCloses_[60]{};
  unsigned chartCount_ = 0;
  uint32_t chartHits_ = 0, chartMisses_ = 0;
  struct RenderTiming {
    uint32_t count = 0, last = 0, maximum = 0;
    uint64_t total = 0;
    void record(uint32_t elapsed) {
      ++count;
      last = elapsed;
      maximum = std::max(maximum, elapsed);
      total += elapsed;
    }
  } redrawTiming_, clockTiming_, chartTiming_;
  struct RenderTimer {
    RenderTiming& timing;
    uint32_t started = micros();
    ~RenderTimer() { timing.record(micros() - started); }
  };
  tab5::ScreenLayout screen_ = tab5::tab5Screen;
  ConfigStore configStore_;
  DeviceConfig config_{};
  SemaphoreHandle_t configMutex_ = nullptr;
  uint32_t configGeneration_ = 1;
  uint32_t endpointGeneration_ = 1;
  QueueHandle_t networkQueue_ = nullptr;
  TaskHandle_t networkTask_ = nullptr;
  bool configured_ = false;
  bool setupHelp_ = false;
  inline static std::atomic<bool> timeSynchronized_{false};
  bool diagnostic_ = false;
  WifiSettings wifiSettings_;
  // The main loop and network task hand off these buffers through wifiWork_.
  std::atomic<WifiWork> wifiWork_{WifiWork::Idle};
  WifiAccessPoint scannedNetworks_[WifiSettings::MaxNetworks]{};
  unsigned scannedCount_ = 0;
  WifiCredential pendingNetwork_{};
  WifiSettings::Page touchWifiPage_ = WifiSettings::Page::Closed;
  bool usbWindow_ = false;
  bool clearPending_ = false;
  bool clearHolding_ = false;
  bool inputOverflow_ = false;
  size_t inputLength_ = 0;
  uint32_t usbUntil_ = 0;
  uint32_t rateLimitUntil_ = 0;
  uint32_t wakeUntil_ = 0;
  uint32_t clearHoldStarted_ = 0;
  uint32_t lastReady_ = 0;
  uint32_t lastSerialByte_ = 0;
  uint32_t nonceAt_ = 0;
  char nonce_[33]{};
  char inputLine_[2049]{};
  char encodedPayload_[1925]{};
  uint8_t jsonPayload_[ConfigStore::PayloadLimit + 1]{};
  uint32_t lastClock_ = 0;
  uint32_t lastTouch_ = 0;
  uint32_t lastManualRefresh_ = 0;
  std::atomic<bool> refreshRequested_{false};
  std::atomic<bool> boardFetchInFlight_{false};
  std::atomic<FavoriteWork> favoriteFetchInFlight_{FavoriteWork::None};
  enum class LoadingMarker { None, Quote, EmptyQuote, FavoriteList, Weather, EmptyWeather };
  LoadingMarker drawnLoading_ = LoadingMarker::None;
  uint32_t spinnerDrawnAt_ = 0;
  std::atomic<unsigned> networkReconnects_{0};
  std::atomic<uint32_t> watchedNetworkOperation_{0};
  bool restartedForNetwork_ = false;
  int page_ = 0;
  int period_ = 5;
  int brightness_ = 98;
  int appliedBrightness_ = -1;
  bool dim_ = true;
  bool dimmed_ = false;
  bool touchWasDown_ = false;
  bool swallowTouch_ = false;
  int touchX_ = 0, touchY_ = 0;
  DrawLayout touchLayout_ = DrawLayout::Unknown;
  FavoritePage touchFavoritePage_ = FavoritePage::Closed;
  WeatherPage touchWeatherPage_ = WeatherPage::Current;
  TrafficPage touchTrafficPage_ = TrafficPage::Overview;
  uint32_t touchPresses_ = 0;
  uint32_t keyboardEvents_ = 0;
  int listTouchX_ = -1, listTouchY_ = -1;
  int listRawX_ = -1, listRawY_ = -1;
  tab5::Target touchTarget_{tab5::Hit::None, -1};
  tab5::Symbol touchMain_ = tab5::Symbol::GSPC;
  int touchPage_ = 0;
  bool touchExtra_ = false;
  char status_[32] = "CONFIG REQUIRED";
  static constexpr tab5::Rect setupButton_{32, 560, 440, 80};


  static const char* name(tab5::Symbol s) {
    static const char* names[] = {"Nikkei 225", "TOPIX",     "S&P 500",   "NASDAQ Composite",
                                  "SOX",        "VIX",       "USD / JPY", "Dow Jones",
                                  "NASDAQ 100", "NYSE FANG+"};
    return names[static_cast<unsigned>(s)];
  }
  static const char* displayName(tab5::Symbol s) {
    static const char* names[] = {"日経平均", "TOPIX", "S&P 500", "NASDAQ総合", "SOX", "VIX",
                                  "USD / JPY", "ダウ平均", "NASDAQ 100", "NYSE FANG+"};
    return names[static_cast<unsigned>(s)];
  }
  static const char* ticker(tab5::Symbol s) {
    static const char* names[] = {"N225", "TOPIX", "GSPC", "IXIC", "SOX", "VIX", "USD/JPY",
                                  "DJI", "NDX", "NYSE FANG+"};
    return names[static_cast<unsigned>(s)];
  }
  static const char* phaseLabel(tab5::SessionPhase p) {
    switch (p) {
      case tab5::SessionPhase::Pre: return "開始前";
      case tab5::SessionPhase::Open: return "取引中";
      case tab5::SessionPhase::Break: return "昼休み";
      case tab5::SessionPhase::Post: return "終了";
      case tab5::SessionPhase::Closed: return "休場";
      default: return "状態不明";
    }
  }
  static uint16_t changeColor(int32_t changeBp, bool isVix, uint16_t unchangedColor = green) {
    if (isVix)
      return changeBp < 0 ? green : changeBp > 0 ? red : muted;
    if (changeBp == 0) return unchangedColor;
    return changeBp >= 0 ? green : red;
  }
  static uint16_t changeColor(const tab5::Quote* q) {
    if (!q || !q->hasChange) return white;
    const bool isVix = q->id == tab5::Symbol::VIX ||
                       (q->custom && std::strcmp(q->ticker, "VIX.INDX") == 0);
    return changeColor(q->changeBp, isVix);
  }
  static void priceText(int64_t price, char* out, size_t size) {
    const int64_t whole = price / 10000;
    const unsigned fraction = unsigned((price % 10000) / 100);
    char digits[24];
    snprintf(digits, sizeof(digits), "%lld", static_cast<long long>(whole));
    size_t at = 0, len = strlen(digits);
    for (size_t i = 0; i < len && at + 1 < size; ++i) {
      out[at++] = digits[i];
      if ((len - i - 1) % 3 == 0 && i + 1 < len && at + 1 < size)
        out[at++] = ',';
    }
    if (at + 4 < size) {
      out[at++] = '.';
      out[at++] = char('0' + fraction / 10);
      out[at++] = char('0' + fraction % 10);
      out[at] = 0;
    } else if (size)
      out[size - 1] = 0;
  }
  static void dayText(int32_t day, char* out, size_t size) {
    if (day <= 0) {
      snprintf(out, size, "--");
      return;
    }
    snprintf(out, size, "%04d-%02d-%02d", int(day / 10000), int((day / 100) % 100), int(day % 100));
  }
  static void epochText(int64_t epoch, char* out, size_t size) {
    if (epoch <= 0) {
      snprintf(out, size, "--:--");
      return;
    }
    time_t local = static_cast<time_t>(epoch + 9 * 3600);
    struct tm parts{};
    gmtime_r(&local, &parts);
    snprintf(out, size, "%02d:%02d", parts.tm_hour, parts.tm_min);
  }
  static void epochDateTimeText(int64_t epoch, char* out, size_t size) {
    if (epoch <= 0) { snprintf(out, size, "--/-- --:--"); return; }
    time_t local = static_cast<time_t>(epoch + 9 * 3600);
    struct tm parts{};
    gmtime_r(&local, &parts);
    snprintf(out, size, "%02d/%02d %02d:%02d", parts.tm_mon + 1, parts.tm_mday,
             parts.tm_hour, parts.tm_min);
  }
  static const char* windDirection(int degrees) {
    static const char* const points[] = {"北", "北北東", "北東", "東北東", "東", "東南東", "南東", "南南東",
                                         "南", "南南西", "南西", "西南西", "西", "西北西", "北西", "北北西"};
    return points[((degrees + 11) % 360) / 22];
  }
  static const char* eventName(tab5::SessionEvent event) {
    switch (event) {
      case tab5::SessionEvent::Open: return "開始";
      case tab5::SessionEvent::Break: return "昼休み";
      case tab5::SessionEvent::Resume: return "再開";
      case tab5::SessionEvent::Close: return "終了";
      default: return "";
    }
  }
  void drawLoadingSpinner(int x, int y, uint32_t now) {
    constexpr int offsets[8][2] = {{0, -9}, {6, -6}, {9, 0}, {6, 6},
                                    {0, 9}, {-6, 6}, {-9, 0}, {-6, -6}};
    const unsigned frame = (now / 120u) % 8;
    auto& display = platform_.displayRegion(x - 11, y - 11, 23, 23);
    for (unsigned i = 0; i < 8; ++i) {
      const unsigned point = (frame + i) % 8;
      const uint16_t shade = i < 3 ? blue : i < 5 ? muted : control;
      display.fillCircle(x + offsets[point][0], y + offsets[point][1], 2, shade);
    }
  }
  LoadingMarker loadingMarker() const {
    if (!configured_ || !networkTask_ || diagnostic_ || wifiSettings_.page != WifiSettings::Page::Closed)
      return LoadingMarker::None;

    const bool connecting = !std::strcmp(status_, "CONFIG REQUIRED") ||
                            !std::strcmp(status_, "CONFIGURED") ||
                            !std::strcmp(status_, "JOINING") ||
                            !std::strcmp(status_, "SYNCING NTP");
    const bool online = !std::strcmp(status_, "ONLINE") || !std::strcmp(status_, "WEATHER ONLINE");
    const bool canQueue = !rateLimitUntil_ && config_.wifiCount && (connecting || online);
    const auto pending = favoriteWorkRequested_.load();
    const auto inFlight = favoriteFetchInFlight_.load();
    const auto requesting = [&](FavoriteWork work) {
      return work != FavoriteWork::None && (inFlight == work || (canQueue && pending == work));
    };

    if (trafficMode_) {
      const auto work = FavoriteWork::TrafficIncidents;
      if (inFlight != work && pending != work) return LoadingMarker::None;
      return LoadingMarker::FavoriteList;
    }
    if (weatherMode_) {
      if (jmaChartZoomed_) return LoadingMarker::None;
      const auto work = weatherOverview_ ? FavoriteWork::Weather : weatherPage_ == WeatherPage::JmaOverview ? FavoriteWork::JmaOverview :
                        weatherPage_ == WeatherPage::JmaChart ? FavoriteWork::JmaChart : FavoriteWork::Weather;
      if (!requesting(work)) return LoadingMarker::None;
      return work == FavoriteWork::Weather && !weatherLoaded_ ? LoadingMarker::EmptyWeather : LoadingMarker::Weather;
    }
    if (favoritePage_ != FavoritePage::Closed && favoritePage_ != FavoritePage::Detail)
      return requesting(favoriteWork_) ? LoadingMarker::FavoriteList : LoadingMarker::None;

    const bool active = favoriteViewing_ ? requesting(FavoriteWork::Quote) :
                        boardFetchInFlight_.load() ||
                        (canQueue && (refreshRequested_.load() || (!board_.valid && connecting)));
    if (!active) return LoadingMarker::None;
    const auto* quote = currentQuote();
    return !quote || !quote->hasPrice ? LoadingMarker::EmptyQuote : LoadingMarker::Quote;
  }
  void drawLoadingMarker(uint32_t now, bool drawLabel) {
    if (drawnLoading_ == LoadingMarker::None) return;
    spinnerDrawnAt_ = now;
    if (drawnLoading_ == LoadingMarker::FavoriteList) {
      drawLoadingSpinner(trafficMode_ ? 972 : 338, 126, now);
      return;
    }

    if (drawLabel)
      drawBoardButton(screen_.footer(tab5::refresh), "取得中", BoardIcon::None, control, white);
    drawLoadingSpinner(screen_.footer(tab5::refresh).x + 22, screen_.footer(tab5::refresh).y + 32, now);
    if (drawnLoading_ == LoadingMarker::EmptyQuote) {
      if (drawLabel) {
        auto& display = platform_.display();
        display.setTextDatum(lgfx::textdatum_t::middle_left);
        display.setFont(&fonts::lgfxJapanGothic_20);
        display.setTextColor(muted, panel);
        smoothfont::drawNative(display, "データ取得中", 94, 307);
      }
      drawLoadingSpinner(72, 307, now);
    } else if (drawnLoading_ == LoadingMarker::EmptyWeather) {
      drawLoadingSpinner(640, 316, now);
    }
  }
  static void onTimeSynchronized(timeval* now) {
    if (now && now->tv_sec >= 1700000000)
      timeSynchronized_ = true;
  }
  static bool synchronizedTime(struct tm& local) {
    if (!timeSynchronized_)
      return false;
    return getLocalTime(&local, 0);
  }
  static void quoteTimeText(const tab5::Quote& quote, char* out, size_t size) {
    if (!quote.hasPrice || !quote.hasDay) {
      snprintf(out, size, "取得待ち");
      return;
    }
    const int month = (quote.day / 100) % 100;
    const int day = quote.day % 100;
    const char* stale = quote.quality == 1 ? "  更新停止" : "";
    if (quote.hasAsOf) {
      char observed[12];
      epochText(quote.asOf, observed, sizeof(observed));
      snprintf(out, size, "%02d/%02d %s 遅延%s", month, day, observed, stale);
    } else {
      snprintf(out, size, "%02d/%02d 終値%s", month, day, stale);
    }
  }
  static void favoriteSummaryTimeText(const FavoriteSummaryItem& item, char* out, size_t size) {
    tab5::Quote quote;
    quote.hasPrice = item.hasPrice;
    quote.hasDay = item.hasDay;
    quote.hasAsOf = item.hasAsOf;
    quote.day = item.day;
    quote.asOf = item.asOf;
    quote.kind = item.kind;
    quote.quality = item.quality;
    quoteTimeText(quote, out, size);
  }

  // Fit text to its column while always restoring the scale for subsequent drawing.
  static int drawFitted(lgfx::LGFXBase& d, const char* text, int x, int y, int width, float preferred = 1.0f) {
    d.setTextSize(1);
    int smoothAdvance = 0;
    if (smoothfont::drawFitted(d, text, x, y, width, preferred, smoothAdvance)) return smoothAdvance;
    const int measured = d.textWidth(text);
    const float scale = std::min(preferred, float(width) / std::max(1, measured));
    d.setTextSize(scale);
    const int advance = d.drawString(text, x, y);
    d.setTextSize(1);
    return advance;
  }
  int drawFitted(const char* text, int x, int y, int width, float preferred = 1.0f) {
    return drawFitted(platform_.display(), text, x, y, width, preferred);
  }
  // Keep labels at the selected font size. Long company names lose their tail
  // rather than being scaled down until they become unreadable.
  static int drawClipped(lgfx::LGFXBase& d, const char* text, int x, int y, int width) {
    if (!text || width <= 0) return 0;
    d.setTextSize(1);
    const int fullWidth = d.textWidth(text);
    if (fullWidth <= width) {
      int advance = 0;
      if (!smoothfont::drawFitted(d, text, x, y, width, 1, advance)) advance = d.drawString(text, x, y);
      d.setTextSize(1);
      return advance;
    }

    constexpr char suffix[] = "...";
    const int suffixWidth = d.textWidth(suffix);
    if (suffixWidth > width) return 0;
    char clipped[96]{};
    size_t used = 0;
    const auto* c = reinterpret_cast<const unsigned char*>(text);
    const size_t length = std::strlen(text);
    size_t offset = 0;
    while (offset < length) {
      size_t count = c[offset] < 0x80 ? 1 : (c[offset] & 0xE0) == 0xC0 ? 2 :
                     (c[offset] & 0xF0) == 0xE0 ? 3 : (c[offset] & 0xF8) == 0xF0 ? 4 : 1;
      if (offset + count > length) break;
      bool valid = true;
      for (size_t i = 1; i < count; ++i)
        if ((c[offset + i] & 0xC0) != 0x80) valid = false;
      if (!valid) count = 1;
      if (used + count + sizeof(suffix) > sizeof(clipped)) break;
      std::memcpy(clipped + used, c + offset, count);
      clipped[used + count] = 0;
      if (d.textWidth(clipped) + suffixWidth > width) break;
      used += count;
      offset += count;
    }
    std::memcpy(clipped + used, suffix, sizeof(suffix));
    int advance = 0;
    if (!smoothfont::drawFitted(d, clipped, x, y, width, 1, advance)) advance = d.drawString(clipped, x, y);
    d.setTextSize(1);
    return advance;
  }
  int drawClipped(const char* text, int x, int y, int width) {
    return drawClipped(platform_.display(), text, x, y, width);
  }
  bool loadConfig() {
    const auto loaded = configStore_.load(config_);
    configured_ = loaded == ConfigStore::Load::Active || loaded == ConfigStore::Load::Fallback;
    if (configured_) {
      brightness_ = config_.brightness;
      dim_ = config_.night;
    } else if (configStore_.loadInitialWifi(config_.wifi[0])) {
      config_.wifiCount = 1;
    }
    return configured_;
  }
  void clearBoard() {
    // Construct directly in app storage. A Board holds sixty points for each symbol.
    new (&board_) tab5::Board{};
    selection_.reset();
    page_ = 0;
    weather_ = WeatherData{};
    weatherLoaded_ = false;
    weatherFailed_ = false;
    jmaOverviewLoaded_ = false;
    jmaOverviewFailed_ = false;
    jmaOverview_.valid = false;
    jmaOverview_.text[0] = 0;
    jmaOverviewPage_ = 0;
    jmaChartLoaded_ = false;
    jmaChartFailed_ = false;
    jmaChartLength_ = 0;
    jmaChartObservedAt_[0] = 0;
    jmaChartDrawOk_ = false;
    jmaChartZoomed_ = false;
    weatherMode_ = false;
    weatherVisibleRequested_ = false;
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    favorites_ = FavoritesData{};
    favoriteSummary_ = FavoriteSummaryData{};
    tickerResults_ = FavoritesData{};
    favoriteListPage_ = 0;
    tickerResultsPage_ = 0;
    favoriteQuote_ = tab5::Quote{};
    favoriteQuoteLoading_ = false;
    favoriteQuoteFailed_ = false;
    favoriteRequestGeneration_.fetch_add(1);
    favoriteViewing_ = false;
    favoriteViewingRequested_ = false;
    favoritePage_ = FavoritePage::Closed;
    favoriteDetailFromBoard_ = false;
    favoriteWork_ = FavoriteWork::None;
    favoriteWorkRequested_ = FavoriteWork::None;
    favoriteTicker_[0] = favoriteName_[0] = favoriteQuery_[0] = 0;
    favoriteRequestTicker_[0] = 0;
    favoriteRequestQuery_[0] = 0;
    if (configMutex_)
      xSemaphoreGive(configMutex_);
  }
  void clearTrafficState() {
    trafficVisibleRequested_ = false;
    trafficGeneration_ = favoriteRequestGeneration_.fetch_add(1) + 1;
    trafficIncidents_.reset();
    trafficPage_ = TrafficPage::Overview;
    trafficIncidentExpiresAt_ = trafficIncidentNextFetchAt_ = 0;
    trafficIncidentExpired_ = trafficIncidentWaiting_ = false;
    trafficRoadIndex_ = -1;
    trafficRoadNumber_[0] = 0;
    trafficListPage_ = 0;
    trafficCategoryFilter_ = -1;
    auto pending=favoriteWorkRequested_.load();
    if(pending==FavoriteWork::TrafficIncidents)
      favoriteWorkRequested_.compare_exchange_strong(pending,FavoriteWork::None);
  }
  const tab5::TrafficFullSnapshot& trafficData() const {
    static const tab5::TrafficFullSnapshot empty{};
    return trafficIncidents_ ? *trafficIncidents_ : empty;
  }
  void expireTrafficIncidents(bool expired) {
    trafficIncidents_.reset();
    if (trafficPage_ == TrafficPage::Incidents && trafficRoadIndex_ >= 0)
      showTrafficPage(TrafficPage::Roads);
    trafficRoadIndex_ = -1;
    trafficRoadNumber_[0] = 0;
    trafficIncidentExpired_ = expired;
  }
  void publishConfig(const DeviceConfig& next, bool wifiOnly = false) {
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    config_ = next;
    ++configGeneration_;
    if (!wifiOnly)
      ++endpointGeneration_;
    if (configMutex_)
      xSemaphoreGive(configMutex_);
    if (!wifiOnly)
      configured_ = true;
    clearTrafficState();
    refreshRequested_ = true;
    if (!wifiOnly) {
      rateLimitUntil_ = 0;
      clearBoard();
    }
    brightness_ = config_.brightness;
    dim_ = config_.night;
  }
  void clearPublishedConfig() {
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    volatile uint8_t* bytes = reinterpret_cast<volatile uint8_t*>(&config_);
    for (size_t i = 0; i < sizeof(config_); ++i)
      bytes[i] = 0;
    ++configGeneration_;
    ++endpointGeneration_;
    if (configMutex_)
      xSemaphoreGive(configMutex_);
    configured_ = false;
    clearTrafficState();
    refreshRequested_ = false;
    rateLimitUntil_ = 0;
    clearBoard();
  }
  uint32_t copyConfig(DeviceConfig& copy, uint32_t& endpointGeneration) {
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    copy = config_;
    endpointGeneration = endpointGeneration_;
    uint32_t generation = configGeneration_;
    if (configMutex_)
      xSemaphoreGive(configMutex_);
    return generation;
  }
  void drawMarketStatus(const char* market, const tab5::Session& session, int x, int width) {
    auto& d = platform_.display();
    char label[56], next[12];
    const uint16_t phaseColor = session.phase == tab5::SessionPhase::Open ? green : muted;
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(white, bg);
    smoothfont::drawNative(d, market, x, 11);
    d.fillRoundRect(x, 43, std::min(width, 112), 24, 8, control);
    d.setTextColor(phaseColor, control);
    drawFitted(phaseLabel(session.phase), x + 7, 46, std::min(width, 98));
    if (session.nextEvent != tab5::SessionEvent::Unknown && session.nextAt > 0) {
      epochText(session.nextAt, next, sizeof(next));
      snprintf(label, sizeof(label), "%s %s", next, eventName(session.nextEvent));
      d.setFont(&fonts::lgfxJapanGothic_16);
      d.setTextColor(muted, bg);
      drawFitted(label, x + 116, 47, std::max(20, width - 116));
    }
  }
  void drawClock(bool force = false) {
    struct tm local{};
    const bool replay = board_.valid && board_.replay;
    bool clockReady = false;
    if (replay) {
      const time_t demoJst = static_cast<time_t>(board_.generatedAt + 9 * 3600);
      clockReady = gmtime_r(&demoJst, &local) != nullptr;
    } else {
      clockReady = synchronizedTime(local);
    }
    char clock[20] = "waiting";
    if (clockReady) snprintf(clock, sizeof(clock), "%02d:%02d:%02d", local.tm_hour, local.tm_min, local.tm_sec);
    if (!force && std::strcmp(clockDrawn_, clock) == 0) return;
    strlcpy(clockDrawn_, clock, sizeof(clockDrawn_));
    RenderTimer timer{clockTiming_};
    const bool buffered = clockLayer_.getBuffer() != nullptr;
    lgfx::LGFXBase& d = buffered ? static_cast<lgfx::LGFXBase&>(clockLayer_) : platform_.displayRegion(20, 8, 222, 46);
    const int x = buffered ? 0 : 20;
    const int y = buffered ? 0 : 8;
    d.fillRect(x, y, 222, 46, bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    if (clockReady) {
      d.setTextColor(white, bg);
      d.setFont(&fonts::lgfxJapanGothic_40);
      drawFitted(d, clock, x + 4, y + 7, 166);
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, bg);
      smoothfont::drawNative(d, "JST", x + 178, y + 22);
    } else {
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, bg);
      smoothfont::drawNative(d, "NTP 同期待ち", x + 4, y + 17);
    }
    if (buffered)
      clockLayer_.pushSprite(&platform_.displayRegion(20, 8, 222, 46), 20, 8);
  }
  void drawHeader() {
    auto& d = platform_.display();
    d.fillRect(0, 0, 888, 80, bg);
    const bool replay = board_.valid && board_.replay;
    drawClock(true);

    drawBoardButton(marketNav, "相場", BoardIcon::Market,
                    !weatherMode_ && !trafficMode_ ? selectedControl : control,
                    !weatherMode_ && !trafficMode_ ? bg : white);
    drawBoardButton(weatherNav, "天気", BoardIcon::Weather,
                    weatherMode_ ? selectedControl : control, weatherMode_ ? bg : white);
    drawBoardButton(trafficNav, "交通", BoardIcon::Traffic,
                    trafficMode_ ? selectedControl : control, trafficMode_ ? bg : white);
    const bool connected = WiFi.status() == WL_CONNECTED;
    drawBoardIcon(d, BoardIcon::Wifi, 400, 59, connected ? green : muted);
    d.setFont(&fonts::lgfxJapanGothic_16);
    d.setTextColor(connected ? green : muted, bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    drawFitted(connected ? "接続" : "切断", 426, 60, 64);
    if (!weatherMode_ && !trafficMode_ && replay && std::strcmp(status_, "ONLINE") != 0) {
      d.setFont(&fonts::lgfxJapanGothic_16);
      d.setTextColor(amber, bg);
      drawFitted("更新停止", 492, 60, 80);
    }
    if (weatherMode_) {
      d.fillRect(584, 0, 672, 80, bg);
      d.setTextDatum(lgfx::textdatum_t::middle_left);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(white, bg);
      drawFitted("天気予報", 600, 39, 140);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(muted, bg);
      const char* label = weather_.location[0] ? weather_.location : "現在地";
      drawClipped(label, 760, 39, 480);
      drawBatteryIndicator(false, true);
      return;
    }
    if (trafficMode_) {
      d.fillRect(584,0,672,80,bg);
      d.setTextDatum(lgfx::textdatum_t::middle_left);
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(white, bg);
      smoothfont::drawNative(d, "交通情報", 600, 39);
      const bool replayTraffic = trafficData().common.valid && trafficData().common.mode == tab5::TrafficMode::Replay;
      d.setTextColor(replayTraffic ? amber : muted, bg);
      smoothfont::drawNative(d, replayTraffic ? "REPLAY" : "LIVE", 748, 39);
      d.setTextColor(muted, bg);
      smoothfont::drawNative(d, "高速道路", 884, 39);
    } else {
      drawMarketStatus("東京", board_.jp, 590, 138);
      drawMarketStatus("米国", board_.us, 736, 146);
      drawFX();
    }
    drawBatteryIndicator(false, true);
  }

  void drawBatteryIndicator(bool zoomed = false, bool forceDraw = false) {
    const uint32_t now = millis();
    if (!batterySampledAt_ || now - batterySampledAt_ >= 15000) {
      batterySampledAt_ = now;
      const int oldPercent = batteryPercent_;
      const bool oldCharging = batteryCharging_;
      const auto power = platform_.battery();
      batteryPercent_ = power.percent;
      batteryCharging_ = power.charging;
      batteryDisplayDirty_ = batteryDisplayDirty_ || oldPercent != batteryPercent_ || oldCharging != batteryCharging_;
    }
    if (!forceDraw && !batteryDisplayDirty_) return;
    const int x = zoomed ? 30 : 258, y = zoomed ? screen_.height - 50 : 60;
    auto& d = platform_.displayRegion(x, y, 125, 26);
    constexpr uint16_t surface = bg;
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, surface);
    d.fillRect(x, y, 125, 26, surface);
    d.drawRoundRect(x, y + 3, 22, 12, 2, muted);
    d.fillRect(x + 22, y + 6, 3, 6, muted);
    if (batteryPercent_ >= 0)
      d.fillRect(x + 2, y + 5, std::max(1, 17 * batteryPercent_ / 100), 8, batteryPercent_ <= 15 ? amber : blue);
    char label[16];
    if (batteryPercent_ >= 0) snprintf(label, sizeof(label), "%d%%", batteryPercent_);
    else strlcpy(label, "--%", sizeof(label));
    smoothfont::drawNative(d, label, x + 32, y);
    if (batteryCharging_) {
      const int bx = x + 87, by = y + 4;
      d.fillTriangle(bx + 5, by, bx, by + 8, bx + 5, by + 8, amber);
      d.fillTriangle(bx + 3, by + 7, bx + 10, by + 7, bx + 3, by + 16, amber);
    }
    batteryDisplayDirty_ = false;
  }
  void drawFX() {
    auto& d = platform_.display();
    constexpr uint16_t card = 0x1106; // #102337
    d.fillRoundRect(888, 0, 368, 80, 10, card);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, card);
    smoothfont::drawNative(d, "USD/JPY", 908, 10);

    const int index = board_.quoteIndex(tab5::Symbol::USDJPY);
    if (index < 0 || !board_.quotes[index].hasPrice) {
      d.setTextColor(muted, card);
      smoothfont::drawNative(d, "取得待ち", 908, 49);
      return;
    }
    const auto& q = board_.quotes[index];
    char value[32], info[64];
    priceText(q.price, value, sizeof(value));
    quoteTimeText(q, info, sizeof(info));

    d.setTextDatum(lgfx::textdatum_t::top_right);
    d.setFont(&fonts::lgfxJapanGothic_32);
    d.setTextColor(white, card);
    drawFitted(value, 1107, 18, 111);
    if (q.hasChange) {
      char change[20];
      snprintf(change, sizeof(change), "%+.2f%%", q.changeBp / 100.0);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(changeColor(&q), card);
      drawFitted(change, 1234, 21, 115, 1.08f);
    }
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(q.quality == 1 ? amber : muted, card);
    drawFitted(info, 908, 52, 218);
  }
  const tab5::Quote* currentQuote() const {
    if (favoriteViewing_)
      return std::strcmp(favoriteQuote_.ticker, favoriteTicker_) == 0 ? &favoriteQuote_ : nullptr;
    int i = board_.quoteIndex(selection_.current());
    return i < 0 ? nullptr : &board_.quotes[i];
  }
  void drawMain() {
    auto& d = platform_.display();
    d.fillRoundRect(24, 96, 704, screen_.height - 200, 20, panel);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setTextColor(white, panel);
    const auto symbol = selection_.current();
    const char* title = favoriteViewing_ ? favoriteName_ : displayName(symbol);
    const char* code = favoriteViewing_ ? favoriteTicker_ : ticker(symbol);
    if (favoriteViewing_) {
      d.setFont(&fonts::lgfxJapanGothic_32);
      drawClipped(title, 52, 103, 648);
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, panel);
      smoothfont::drawNative(d, code, 54, 143);
    } else {
      d.setFont(&fonts::lgfxJapanGothic_40);
      const int nameWidth = drawFitted(title, 52, 107, 355);
      const int tickerX = std::max(240, 52 + nameWidth + 16);
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, panel);
      drawFitted(code, tickerX, 124, 526 - tickerX);
    }

    const bool pinned = !favoriteViewing_ && selection_.mode() == tab5::Mode::Pin;
    const uint16_t pinColor = pinned ? amber : control;
    if (!favoriteViewing_)
      drawBoardButton(tab5::pin, pinned ? "固定解除" : "固定",
                      pinned ? BoardIcon::Unpin : BoardIcon::Pin, pinColor, pinned ? bg : white);

    const auto* q = currentQuote();
    char value[40];
    if (q && q->hasPrice)
      priceText(q->price, value, sizeof(value));
    else
      strcpy(value, "—");
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_40);
    d.setTextColor(q && q->hasPrice ? white : muted, panel);
    drawFitted(value, 48, 177, 652, 2.6f);

    if (q && q->hasChange) {
      char pct[20];
      snprintf(pct, sizeof(pct), "%+.2f%%", q->changeBp / 100.0);
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(changeColor(q), panel);
      int pctX = 54;
      if (q->hasPrevious) {
        const int64_t delta = q->price - q->previous;
        char absolute[28], signedDelta[32];
        priceText(delta < 0 ? -delta : delta, absolute, sizeof(absolute));
        snprintf(signedDelta, sizeof(signedDelta), "%c%s", delta < 0 ? '-' : '+', absolute);
        pctX += drawFitted(signedDelta, 54, 285, 190, 1.18f) + 16;
      }
      drawFitted(pct, pctX, 285, 375 - pctX, 1.18f);
    }

    d.fillRect(52, 353, 648, 1, line);
    if (q) {
      char priceTime[64];
      quoteTimeText(*q, priceTime, sizeof(priceTime));
      d.setTextDatum(lgfx::textdatum_t::top_right);
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(q->quality == 1 ? amber : muted, panel);
      drawFitted(priceTime, 700, 295, 303);
      if (q->hasPrevious) {
        char prior[32], priorLine[64];
        priceText(q->previous, prior, sizeof(prior));
        snprintf(priorLine, sizeof(priorLine), "前日終値  %s", prior);
        d.setTextColor(white, panel);
        drawFitted(priorLine, 700, 364, 385);
      }
    }
    drawChart(q);
  }

  static constexpr int chartX = 60, chartY = 419, chartWidth = 628, chartMargin = 6;

  void drawChartPlot(lgfx::LGFXBase& d, int x, int y, int height,
                     const tab5::Point* points, unsigned count) {
    int64_t low = points[0].close, high = low;
    for (unsigned i = 1; i < count; ++i) {
      low = std::min(low, points[i].close);
      high = std::max(high, points[i].close);
    }
    const int64_t padding = std::max<int64_t>(1, (high - low) / 10);
    low -= padding;
    high += padding;
    const auto pointX = [count](unsigned i) {
      return count == 1 ? chartWidth / 2 : int(i * chartWidth / (count - 1));
    };
    const auto pointY = [points, low, high, height](unsigned i) {
      return height - int((points[i].close - low) * height / (high - low));
    };

    d.startWrite();
    if (count > 1) {
      // The area under the curve uses a single high-precision color per row.
      // Quantize its four dither phases once, then reuse the resulting pixels.
      int16_t top[chartWidth + 1]{};
      for (unsigned i = 1; i < count; ++i) {
        const int x1 = pointX(i - 1), x2 = pointX(i);
        const int y1 = pointY(i - 1), y2 = pointY(i);
        for (int px = x1; px <= x2; ++px)
          top[px] = y1 + (y2 - y1) * (px - x1) / (x2 - x1);
      }
      const lgfx::rgb565_t base(panel);
      const render::Color surface{base.R8() / 255.0f, base.G8() / 255.0f, base.B8() / 255.0f};
      const render::Color ink{0.19f, 0.49f, 0.76f, 0.32f};
      const std::vector<render::Stop> stops{{0, render::over(ink, surface)}, {1, surface}};
      lgfx::rgb565_t row[chartWidth + 1];
      for (int py = 0; py <= height; ++py) {
        const auto shade = render::sample(stops, float(py) / height);
        uint16_t colors[4];
        for (int phase = 0; phase < 4; ++phase)
          colors[phase] = render::rgb565(shade, chartX + phase, chartY + py);
        for (int px = 0; px <= chartWidth; ++px)
          row[px] = py >= top[px] ? colors[px & 3] : panel;
        d.pushImage(x, y + py, chartWidth + 1, 1, row);
      }
    }
    for (int grid = 0; grid < 3; ++grid) {
      const int gridY = y + grid * height / 2;
      for (int left = x; left < x + chartWidth; left += 10)
        d.drawFastHLine(left, gridY, std::min(4, x + chartWidth - left), line);
    }
    for (unsigned i = 0; i < count; ++i) {
      const int px = x + pointX(i), py = y + pointY(i);
      if (i > 0)
        d.drawWideLine(x + pointX(i - 1), y + pointY(i - 1), px, py, 1.8f, blue);
      if (count <= 6) {
        d.fillSmoothCircle(px, py, 5, blue);
        d.fillSmoothCircle(px, py, 3, panel);
      }
    }
    d.endWrite();
  }

  void drawChart(const tab5::Quote* q) {
    RenderTimer timer{chartTiming_};
    auto& d = platform_.display();
    const int height = 132 + screen_.height - 720;
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, panel);
    if (!q || q->seriesCount == 0) {
      smoothfont::drawNative(d, favoriteViewing_ && favoriteQuoteLoading_ ? "価格・チャート取得中..." :
                   favoriteViewing_ && favoriteQuoteFailed_ ? "取得失敗  再取得してください" :
                   "確定日足なし", 52, 364);
      return;
    }
    const unsigned count = std::min<unsigned>(q->seriesCount, unsigned(period_));
    const auto* points = q->series + q->seriesCount - count;
    char label[40];
    snprintf(label, sizeof(label), "確定日足   %u日", count);
    d.setFont(&fonts::lgfxJapanGothic_16);
    drawFitted(d, label, 52, 364, 200);

    if (chartLayer_.getBuffer()) {
      bool same = chartCount_ == count;
      for (unsigned i = 0; same && i < count; ++i) same = chartCloses_[i] == points[i].close;
      if (same) {
        ++chartHits_;
      } else {
        ++chartMisses_;
        chartLayer_.fillScreen(panel);
        drawChartPlot(chartLayer_, chartMargin, chartMargin, height, points, count);
        for (unsigned i = 0; i < count; ++i) chartCloses_[i] = points[i].close;
        chartCount_ = count;
      }
      chartLayer_.pushSprite(&d, chartX - chartMargin, chartY - chartMargin);
    } else {
      ++chartMisses_;
      drawChartPlot(d, chartX, chartY, height, points, count);
    }
    for (unsigned i = 0; i < count; ++i) {
      if (count <= 6 || i == 0 || i == count / 2 || i == count - 1) {
        const int px = chartX + (count == 1 ? chartWidth / 2 : int(i * chartWidth / (count - 1)));
        const int32_t day = points[i].day;
        char date[8];
        snprintf(date, sizeof(date), "%02d/%02d", int((day / 100) % 100), int(day % 100));
        d.setTextDatum(lgfx::textdatum_t::middle_center);
        d.setFont(&fonts::lgfxJapanGothic_20);
        d.setTextColor(muted, panel);
        drawFitted(d, date, px, screen_.height - 141, 90);
      }
    }
  }

  void drawRows() {
    auto& d = platform_.display();
    const auto rows = tab5::visibleRows(selection_.current(), board_.extraUS);
    const int marketPages = std::max(1, rows.pageCount());
    const bool showingFavorites = page_ >= marketPages;
    const int favoritePage = page_ - marketPages;
    for (int row = 0; row < 5; ++row) {
      const auto rect = tab5::row(row, screen_);
      d.fillRoundRect(rect.x, rect.y, rect.w, rect.h, 14, panel);
      if (showingFavorites) {
        const int index = favoritePage * 5 + row;
        if (index >= favorites_.count) continue;
        const auto& item = favorites_.items[index];
        d.setTextDatum(lgfx::textdatum_t::top_left);
        d.setTextColor(white, panel);
        d.setFont(&fonts::lgfxJapanGothic_24);
        const FavoriteSummaryItem* summary = nullptr;
        for (uint8_t i = 0; i < favoriteSummary_.count; ++i)
          if (std::strcmp(favoriteSummary_.items[i].ticker, item.ticker) == 0) {
            summary = &favoriteSummary_.items[i];
            break;
          }
        const bool quoteAvailable = summary && summary->hasPrice;
        drawClipped(item.name, rect.x + 20, rect.y + 9, 180);
        if (summary) {
          const int right = rect.x + rect.w - 19;
          const int priceEnd = summary->hasChange ? rect.x + rect.w - 154 : right;
          char value[40];
          if (quoteAvailable) priceText(summary->priceE4, value, sizeof(value));
          else strlcpy(value, "—", sizeof(value));
          d.setTextDatum(lgfx::textdatum_t::top_right);
          d.setFont(&fonts::lgfxJapanGothic_32);
          d.setTextColor(white, panel);
          drawFitted(value, priceEnd, rect.y + 18, priceEnd - (rect.x + 205));
          if (summary->hasChange) {
            char change[20];
            snprintf(change, sizeof(change), "%+.2f%%", summary->changeBp / 100.0);
            d.setFont(&fonts::lgfxJapanGothic_24);
            d.setTextColor(changeColor(summary->changeBp, std::strcmp(summary->ticker, "VIX.INDX") == 0, muted), panel);
            drawFitted(change, right, rect.y + 23, 124, 1.08f);
          }
          d.setTextDatum(lgfx::textdatum_t::top_left);
          d.setFont(&fonts::lgfxJapanGothic_16);
          d.setTextColor(summary->quality == 1 ? amber : muted, panel);
          char tickerStatus[100];
          snprintf(tickerStatus, sizeof(tickerStatus), "%s   %s", item.ticker,
                   summary->quality == 1 ? "遅延" : "更新済み");
          drawFitted(tickerStatus, rect.x + 20, rect.y + 57, rect.w - 40);
        }
        continue;
      }
      tab5::Symbol symbol;
      if (!rows.at(page_, row, symbol))
        continue;
      const int index = board_.quoteIndex(symbol);
      if (index < 0)
        continue;

      const auto& q = board_.quotes[index];
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setTextColor(white, panel);
      d.setFont(&fonts::lgfxJapanGothic_24);
      drawFitted(displayName(symbol), rect.x + 20, rect.y + 13, 180);

      char info[64];
      snprintf(info, sizeof(info), "%s   %s", ticker(symbol), q.quality == 1 ? "遅延" : "更新済み");
      d.setFont(&fonts::lgfxJapanGothic_16);
      d.setTextColor(q.quality == 1 ? amber : muted, panel);
      drawFitted(info, rect.x + 20, rect.y + 57, rect.w - 40);

      d.setTextDatum(lgfx::textdatum_t::top_right);
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(white, panel);
      char price[40];
      if (q.hasPrice)
        priceText(q.price, price, sizeof(price));
      else
        strcpy(price, "—");
      const int priceEnd = q.hasChange ? rect.x + rect.w - 154 : rect.x + rect.w - 19;
      drawFitted(price, priceEnd, rect.y + 18, priceEnd - (rect.x + 205));
      if (q.hasChange) {
        char change[20];
        snprintf(change, sizeof(change), "%+.2f%%", q.changeBp / 100.0);
        d.setFont(&fonts::lgfxJapanGothic_24);
        d.setTextColor(changeColor(&q), panel);
        drawFitted(change, rect.x + rect.w - 19, rect.y + 23, 124, 1.08f);
      }
    }
  }

  static const char* weatherDescription(int code) {
    if (code == 0) return "快晴";
    if (code == 1) return "晴れ";
    if (code <= 3) return "くもり";
    if (code == 45 || code == 48) return "霧";
    if (code == 51 || code == 53 || code == 55 || code == 56 || code == 57) return "霧雨";
    if (code == 61 || code == 63 || code == 65 || code == 66 || code == 67) return "雨";
    if (code == 71 || code == 73 || code == 75 || code == 77) return "雪";
    if (code == 80 || code == 81 || code == 82) return "にわか雨";
    if (code == 85 || code == 86) return "にわか雪";
    if (code == 95 || code == 96 || code == 99) return "雷雨";
    return "天気情報";
  }

  static void drawWeatherIcon(lgfx::LGFXBase& d, int cx, int cy, int size, int code) {
    const int r = size / 7;
    const bool rain = (code >= 51 && code <= 67) || (code >= 80 && code <= 82);
    const bool snow = (code >= 71 && code <= 77) || code == 85 || code == 86;
    const bool thunder = code >= 95 && code <= 99;
    const bool fog = code == 45 || code == 48;
    const bool partly = code == 1 || code == 2;
    const float stroke = std::max(1.6f, size / 44.0f);
    if (code == 0) {
      d.fillCircle(cx, cy, size / 4, amber);
      for (int a = 0; a < 8; ++a) {
        const float angle = a * 0.785398f;
        d.drawWideLine(cx + int(cosf(angle) * size / 3), cy + int(sinf(angle) * size / 3),
                       cx + int(cosf(angle) * size / 2.3f), cy + int(sinf(angle) * size / 2.3f), stroke, amber);
      }
      return;
    }
    if (partly) {
      d.fillCircle(cx - size / 5, cy - size / 5, size / 6, amber);
      d.drawWideLine(cx - size / 5, cy - size * 3 / 7, cx - size / 5, cy - size / 2, stroke, amber);
      d.drawWideLine(cx - size * 3 / 7, cy - size / 5, cx - size / 2, cy - size / 5, stroke, amber);
    }
    const int baseY = cy + (rain || snow || thunder || fog ? 0 : size / 8);
    d.fillRoundRect(cx - size / 3, baseY - r / 2, size * 2 / 3, r * 2, r, blue);
    d.fillCircle(cx - size / 6, baseY - r / 3, r, blue);
    d.fillCircle(cx + size / 12, baseY - r, r + 2, blue);
    if (fog) {
      for (int i = 0; i < 2; ++i)
        d.drawWideLine(cx - size / 3, cy + size / 3 + i * r, cx + size / 3, cy + size / 3 + i * r, stroke, muted);
    } else if (thunder) {
      const int bend = baseY + size * 3 / 8;
      d.drawWideLine(cx + size / 8, baseY + r, cx - size / 10, bend, stroke, amber);
      d.drawWideLine(cx - size / 10, bend, cx + size / 12, bend, stroke, amber);
      d.drawWideLine(cx + size / 12, bend, cx - size / 7, cy + size * 5 / 8, stroke, amber);
    } else if (snow) {
      for (int i = -1; i <= 1; ++i) {
        const int x = cx + i * size / 4;
        const int y = cy + size / 2;
        d.drawLine(x - r / 2, y, x + r / 2, y, blue);
        d.drawLine(x, y - r / 2, x, y + r / 2, blue);
      }
    } else if (rain) {
      for (int i = -1; i <= 1; ++i)
        d.drawWideLine(cx + i * size / 4, cy + size / 3, cx + i * size / 4 - r / 2, cy + size / 2, stroke, blue);
    }
  }

  void drawWeatherWrapped(const char* text, int x, int y, int width, int lineHeight, int maxLines) {
    if (!text || !*text) return;
    auto& d = platform_.display();
    const auto* bytes = reinterpret_cast<const unsigned char*>(text);
    const size_t length = strlen(text);
    size_t offset = 0;
    for (int lineNo = 0; lineNo < maxLines && offset < length; ++lineNo) {
      char lineText[128]{};
      size_t used = 0;
      while (offset < length) {
        size_t n = bytes[offset] < 0x80 ? 1 : (bytes[offset] & 0xE0) == 0xC0 ? 2 : (bytes[offset] & 0xF0) == 0xE0 ? 3 : 4;
        if (offset + n > length || used + n >= sizeof(lineText)) break;
        memcpy(lineText + used, bytes + offset, n); lineText[used + n] = 0;
        if (d.textWidth(lineText) > width) { lineText[used] = 0; break; }
        used += n; offset += n;
      }
      if (!used && offset < length) { ++offset; continue; }
      smoothfont::drawNative(d, lineText, x, y + lineNo * lineHeight);
    }
  }

  void drawWeatherTabs() {
    auto& d = platform_.display();
    constexpr int xs[] = {40, 280, 520, 760, 1000};
    const char* labels[] = {"現在", "時間別", "週間", "概況", "天気図"};
    for (int i = 0; i < 5; ++i) {
      const bool selected = static_cast<int>(weatherPage_) == i;
      d.fillRoundRect(xs[i], 104, 224, 54, 12, selected ? selectedControl : panel);
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(selected ? bg : white, selected ? selectedControl : panel);
      smoothfont::drawNative(d, labels[i], xs[i] + 112, 131);
    }
  }

  bool trafficDataReady() const {
    const auto& data = trafficData();
    return data.common.valid && data.hasCounts &&
        (data.common.status == tab5::TrafficStatus::Ok || data.common.status == tab5::TrafficStatus::Partial);
  }

  bool trafficMatches(const tab5::TrafficFullIncident& item) const {
    using Category = tab5::TrafficIncidentCategory;
    if (trafficRoadIndex_ >= 0) return item.includesRoad(static_cast<uint16_t>(trafficRoadIndex_));
    if (trafficCategoryFilter_ == 1) return item.category == Category::Congestion;
    if (trafficCategoryFilter_ == 2) return item.category == Category::Accident;
    if (trafficCategoryFilter_ == 3)
      return item.category == Category::Roadworks || item.category == Category::LaneClosed || item.category == Category::RoadClosed;
    return true;
  }

  uint16_t visibleTrafficIncidentCount() const {
    uint16_t count = 0;
    for (const auto& item : trafficData().items)
      if (trafficMatches(item)) ++count;
    return count;
  }

  int trafficPageCount() const {
    const int count = trafficPage_ == TrafficPage::Roads ? trafficData().roadCount : visibleTrafficIncidentCount();
    const int pageSize = trafficPage_ == TrafficPage::Roads ? screen_.trafficRoadRows() : screen_.trafficIncidentRows();
    return std::max(1, (count + pageSize - 1) / pageSize);
  }

  void showTrafficPage(TrafficPage page, uint16_t listPage = 0) {
    trafficPage_ = page;
    trafficListPage_ = listPage;
    trafficCategoryFilter_ = -1;
    trafficRoadIndex_ = -1;
    trafficRoadNumber_[0] = 0;
  }

  void drawTrafficOverview() {
    auto& d = platform_.display();
    const struct { const char* label; BoardIcon icon; uint32_t count; uint16_t color; } tiles[] = {
      {"渋滞", BoardIcon::Jam, trafficData().congestion, amber},
      {"事故", BoardIcon::Accident, trafficData().accident, red},
      {"規制", BoardIcon::Restriction, trafficData().restrictionCount, blue},
    };
    for (int i = 0; i < 3; ++i) {
      const auto rect = trafficTile(i);
      const auto& tile = tiles[i];
      d.fillRoundRect(rect.x, rect.y, rect.w, rect.h, 16, control);
      drawBoardIcon(d, tile.icon, rect.x + 26, rect.y + 28, tile.color);
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(white, control);
      smoothfont::drawNative(d, tile.label, rect.x + 68, rect.y + 20);
      char value[20];
      snprintf(value, sizeof(value), "%lu件", static_cast<unsigned long>(tile.count));
      d.setFont(&fonts::lgfxJapanGothic_40);
      d.setTextColor(tile.color, control);
      drawFitted(value, rect.x + 30, rect.y + 75, rect.w - 60, 1.5f);
    }
    drawBoardButton(trafficRoadsButton, "周辺高速", BoardIcon::Traffic, control, white);
    drawBoardButton(trafficAllButton, "事故・規制", BoardIcon::Alert, control, white);
  }

  void drawTrafficRoads() {
    auto& d = platform_.display();
    const int start = trafficListPage_ * screen_.trafficRoadRows();
    const int end = std::min<int>(trafficData().roadCount, start + screen_.trafficRoadRows());
    for (int i = start; i < end; ++i) {
      const auto& road = trafficData().roads[i];
      const auto rect = trafficRoadRow(i - start);
      const int x = rect.x, y = rect.y;
      const uint16_t state = road.roadClosed || road.accident ? red : road.congestion ? amber : road.restrictions ? blue : muted;
      d.fillRoundRect(x, y, rect.w, rect.h, 12, control);
      d.fillRoundRect(x + 14, y + 16, 138, 52, 8, state);
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(bg, state);
      drawFitted(road.roadNumber, x + 83, y + 42, 126);
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(white, control);
      drawClipped(d, road.name[0] ? road.name : "高速道路", x + 170, y + 5, 950);
      d.setFont(&fonts::lgfxJapanGothic_24);
      const struct { const char* label; uint32_t count; uint16_t color; } chips[] = {
        {"渋滞", road.congestion, amber}, {"事故", road.accident, red}, {"規制", road.restrictions, blue},
      };
      for (int chip = 0; chip < 3; ++chip) {
        char label[24];
        snprintf(label, sizeof(label), "%s %lu", chips[chip].label, static_cast<unsigned long>(chips[chip].count));
        d.setTextColor(chips[chip].count ? chips[chip].color : muted, control);
        drawFitted(label, x + 170 + chip * 137, y + 47, 132);
      }
      if (road.hasMaxDelay || road.hasMaxAffected) {
        char impact[80] = "";
        if (road.hasMaxDelay) snprintf(impact, sizeof(impact), "最大遅延 %ld分", static_cast<long>((road.maxDelayS + 30ll) / 60));
        if (road.hasMaxAffected) {
          const size_t used = strlen(impact);
          snprintf(impact + used, sizeof(impact) - used, "%s最大影響 %.1fkm", used ? "  " : "", road.maxAffectedM / 1000.0);
        }
        d.setTextColor(state, control);
        drawFitted(impact, x + 596, y + 47, 548);
      }
    }
    if (!trafficData().roadCount) {
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(muted, panel);
      smoothfont::drawNative(d, "周辺高速に報告なし", 62, 322);
    }
  }

  void drawTrafficIncidents() {
    auto& d = platform_.display();
    const char* title = trafficRoadNumber_[0] ? trafficRoadNumber_ :
        trafficCategoryFilter_ == 1 ? "渋滞" : trafficCategoryFilter_ == 2 ? "事故" :
        trafficCategoryFilter_ == 3 ? "規制" : "すべての報告";
    const uint16_t count = visibleTrafficIncidentCount();
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_28);
    d.setTextColor(white, panel);
    drawClipped(d, title, 62, 184, 780);
    char total[24];
    snprintf(total, sizeof(total), "%u件", static_cast<unsigned>(count));
    d.setTextDatum(lgfx::textdatum_t::top_right);
    smoothfont::drawNative(d, total, 1210, 184);
    const int start = trafficListPage_ * screen_.trafficIncidentRows();
    const int end = std::min<int>(count, start + screen_.trafficIncidentRows());
    int visible = 0;
    for (const auto& item : trafficData().items) {
      if (!trafficMatches(item)) continue;
      const int index = visible++;
      if (index < start) continue;
      if (index >= end) break;
      const int y = 220 + (index - start) * 116;
      const char* category = "その他";
      uint16_t color = muted;
      switch (item.category) {
        case tab5::TrafficIncidentCategory::Accident: category = "事故"; color = red; break;
        case tab5::TrafficIncidentCategory::Congestion: category = "渋滞"; color = amber; break;
        case tab5::TrafficIncidentCategory::RoadClosed: category = "通行止"; color = red; break;
        case tab5::TrafficIncidentCategory::Roadworks: category = "工事"; color = blue; break;
        case tab5::TrafficIncidentCategory::LaneClosed: category = "車線規制"; color = blue; break;
        case tab5::TrafficIncidentCategory::Other: break;
        case tab5::TrafficIncidentCategory::Unknown: category = "不明"; break;
      }
      d.fillRoundRect(60, y, 1158, 106, 12, control);
      d.fillRoundRect(72, y + 18, 160, 68, 10, color);
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(bg, color);
      drawFitted(category, 152, y + 52, 148);
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(white, control);
      char heading[64];
      snprintf(heading, sizeof(heading), "%s%s%s", item.roadNumber[0] ? item.roadNumber : "場所不明",
               item.direction[0] ? "・" : "", item.direction);
      drawClipped(d, heading, 250, y + 5, 418);
      char impact[96] = "";
      if (item.hasLength) snprintf(impact, sizeof(impact), "影響 %.1fkm", item.lengthM / 1000.0);
      if (item.hasDelay) {
        const size_t used = strlen(impact);
        snprintf(impact + used, sizeof(impact) - used, "%s遅延 %ld分", used ? "  " : "",
                 static_cast<long>((item.delayS + 30ll) / 60));
      }
      d.setTextDatum(lgfx::textdatum_t::top_right);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(color, control);
      drawFitted(impact, 1200, y + 7, 520);
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(white, control);
      if (item.from[0]) drawClipped(d, item.from, 250, y + 37, 954);
      if (item.to[0]) {
        char destination[104];
        snprintf(destination, sizeof(destination), "→ %s", item.to);
        drawClipped(d, destination, 250, item.from[0] ? y + 69 : y + 37, 954);
      }
    }
    if (!count) {
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextDatum(lgfx::textdatum_t::top_left);
      d.setTextColor(muted, panel);
      smoothfont::drawNative(d, "該当する報告はありません", 62, 322);
    }
  }

  void drawTraffic() {
    auto& d = platform_.display();
    d.fillRect(0, 80, d.width(), 90, bg);
    const char* pageLabel = trafficPage_ == TrafficPage::Overview ? "交通の概要" :
        trafficPage_ == TrafficPage::Roads ? "周辺高速" : trafficRoadNumber_[0] ? "道路の詳細" : "事故・規制";
    d.setTextDatum(lgfx::textdatum_t::middle_left);
    d.setFont(&fonts::lgfxJapanGothic_32);
    d.setTextColor(white, bg);
    smoothfont::drawNative(d, pageLabel, 56, 132);
    drawBoardButton(trafficRefresh, "更新", BoardIcon::Refresh, control, white);
    const auto& common = trafficData().common;
    const uint32_t deadline = trafficIncidentNextFetchAt_;
    const bool waiting = trafficIncidentWaiting_ && deadline && static_cast<int32_t>(deadline - millis()) > 0;
    d.fillRoundRect(40, 174, 1198, 432 + screen_.height - 720, 16, panel);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    if (!trafficDataReady()) {
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(white, panel);
      const bool loading = loadingMarker() != LoadingMarker::None;
      const char* title = common.status == tab5::TrafficStatus::Disabled ? "交通データは未設定です" :
          loading ? "周辺の交通情報を取得中" : waiting ? "次回の取得を待っています" : "交通データを取得できません";
      smoothfont::drawNative(d, title, 76, 224);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(muted, panel);
      if (waiting) {
        char next[24], label[64];
        epochDateTimeText(time(nullptr) + (deadline - millis()) / 1000u, next, sizeof(next));
        snprintf(label, sizeof(label), "次回取得 %s JST", next);
        smoothfont::drawNative(d, label, 78, 282);
      } else if (!loading && common.status != tab5::TrafficStatus::Disabled) {
        smoothfont::drawNative(d, "位置情報とネットワークを確認してください", 78, 282);
      }
    } else if (trafficPage_ == TrafficPage::Overview) {
      drawTrafficOverview();
    } else {
      trafficListPage_ = std::min<uint16_t>(trafficListPage_, trafficPageCount() - 1);
      if (trafficPage_ == TrafficPage::Roads) drawTrafficRoads();
      else drawTrafficIncidents();
    }
    char fetched[24], nextFetch[24], footer[360];
    int64_t fetchedEpoch = 0, nextEpoch = 0;
    epochDateTimeText(tab5::detail::timestamp(common.fetchedAt, fetchedEpoch) ? fetchedEpoch : 0, fetched, sizeof(fetched));
    if (!tab5::detail::timestamp(common.nextFetchAt, nextEpoch)) nextEpoch = 0;
    if (deadline && static_cast<int32_t>(deadline - millis()) > 0) nextEpoch = time(nullptr) + (deadline - millis()) / 1000u;
    epochDateTimeText(nextEpoch, nextFetch, sizeof(nextFetch));
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(waiting ? amber : muted, panel);
    snprintf(footer, sizeof(footer), "%s  取得 %s   次回 %s   %s%s",
             common.valid && common.mode == tab5::TrafficMode::Replay ? "REPLAY" : "LIVE",
             fetched, nextFetch, common.attribution[0] ? common.attribution : "TomTom",
             waiting ? "  更新待ち" : "");
    drawFitted(footer, 62, screen_.height - 144, 1140);
  }

  bool nextJmaLine(const char* text, size_t length, size_t& offset, size_t& start,
                         size_t& end, char* output, size_t outputSize) {
    if (offset >= length || !output || outputSize < 2) return false;
    start = offset;
    size_t used = 0;
    output[0] = 0;
    auto& d = platform_.display();
    while (offset < length) {
      if (text[offset] == '\n') { ++offset; break; }
      const unsigned char ch = static_cast<unsigned char>(text[offset]);
      const size_t n = ch < 0x80 ? 1 : (ch & 0xE0) == 0xC0 ? 2 : (ch & 0xF0) == 0xE0 ? 3 : 4;
      if (offset + n > length || used + n >= outputSize) break;
      memcpy(output + used, text + offset, n);
      output[used + n] = 0;
      if (d.textWidth(output) > 1120 && used) break;
      used += n;
      offset += n;
    }
    if (offset == start && offset < length) ++offset;
    end = offset;
    return true;
  }

  void drawJmaOverviewPage() {
    auto& d = platform_.display();
    d.fillRoundRect(40, 194, 1198, screen_.height - 324, 16, panel);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_32);
    d.setTextColor(blue, panel);
    smoothfont::drawNative(d, "気象庁 天気概況", 68, 212);
    if (!jmaOverviewLoaded_) {
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(jmaOverviewFailed_ ? amber : muted, panel);
      smoothfont::drawNative(d, jmaOverviewFailed_ ? "概況を取得できません" : "概況を取得しています", 68, 286);
    } else if (!jmaOverview_.valid) {
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(muted, panel);
      smoothfont::drawNative(d, "この地域の天気概況はありません", 68, 286);
    } else {
      char issued[112], issuedTime[32];
      epochDateTimeText(jmaOverview_.issuedAtEpoch, issuedTime, sizeof(issuedTime));
      snprintf(issued, sizeof(issued), "%s  発表 %s JST", jmaOverview_.area, issuedTime);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(muted, panel);
      drawFitted(issued, 68, 254, 1120);

      const char* text = jmaOverview_.text;
      const size_t length = strlen(text);
      size_t lineCount = 0, offset = 0, start = 0, end = 0;
      char scratchLine[256]{};
      d.setFont(&fonts::lgfxJapanGothic_28);
      while (nextJmaLine(text, length, offset, start, end, scratchLine, sizeof(scratchLine))) ++lineCount;
      const uint8_t linesPerPage = 6 + (screen_.height - 720) / 42;
      const uint16_t pageCount = std::max<uint16_t>(1, (lineCount + linesPerPage - 1) / linesPerPage);
      jmaOverviewPage_ = std::min<uint16_t>(jmaOverviewPage_, pageCount - 1);
      const size_t first = size_t(jmaOverviewPage_) * linesPerPage;
      d.setTextColor(white, panel);
      offset = 0;
      for (size_t lineNo = 0; lineNo < first; ++lineNo)
        if (!nextJmaLine(text, length, offset, start, end, scratchLine, sizeof(scratchLine))) break;
      for (size_t lineNo = first; lineNo < lineCount && lineNo < first + linesPerPage; ++lineNo) {
        if (!nextJmaLine(text, length, offset, start, end, scratchLine, sizeof(scratchLine))) break;
        smoothfont::drawNative(d, scratchLine, 68, 286 + int(lineNo - first) * 42);
      }
      char pageLabel[24];
      snprintf(pageLabel, sizeof(pageLabel), "%u / %u", unsigned(jmaOverviewPage_ + 1), unsigned(pageCount));
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, panel);
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      smoothfont::drawNative(d, pageLabel, 640, screen_.height - 162);
      drawBoardButton(screen_.bottomAligned({72, 540, 190, 48}), "前へ", BoardIcon::Back, control, white);
      drawBoardButton(screen_.bottomAligned({1016, 540, 190, 48}), "次へ", BoardIcon::None, control, white);
    }
    drawBoardButton({1016, 204, 190, 46}, "更新", BoardIcon::Refresh, control, white);
  }

  bool drawJmaChartImage(const tab5::Rect& bounds) {
    const uint8_t slot = jmaChartPublishedSlot_.load(std::memory_order_acquire);
    const uint8_t* bytes = jmaChartBuffers_[slot];
    if (!jmaChartLoaded_ || !bytes || jmaChartLength_ < 24)
      return false;

    const uint32_t width = (uint32_t(bytes[16]) << 24) | (uint32_t(bytes[17]) << 16) |
                           (uint32_t(bytes[18]) << 8) | bytes[19];
    const uint32_t height = (uint32_t(bytes[20]) << 24) | (uint32_t(bytes[21]) << 16) |
                            (uint32_t(bytes[22]) << 8) | bytes[23];
    if (!width || !height || width > 2048 || height > 2048)
      return false;

    const float scale = std::min(float(bounds.w) / width, float(bounds.h) / height);
    const int x = bounds.x + (bounds.w - int(width * scale)) / 2;
    const int y = bounds.y + (bounds.h - int(height * scale)) / 2;
    auto& d = platform_.display();
    d.setClipRect(bounds.x, bounds.y, bounds.w, bounds.h);
    const bool drawn = d.drawPng(bytes, static_cast<uint32_t>(jmaChartLength_),
                                 x, y, 0, 0, 0, 0, scale, scale);
    d.clearClipRect();
    return drawn;
  }

  void drawJmaChartPage() {
    auto& d = platform_.display();
    d.fillRoundRect(40, 166, 1198, screen_.height - 270, 16, panel);
    jmaChartDrawOk_ = drawJmaChartImage({324, 170, 632, static_cast<int16_t>(screen_.height - 278)});
    drawBoardButton({54, 176, 270, 52}, "拡大", BoardIcon::None, control, white);
    drawBoardButton({956, 176, 250, 52}, favoriteWork_ == FavoriteWork::JmaChart ? "取得中" : "更新",
                    BoardIcon::Refresh, control, white);
    char observedTime[32]{}, observationLabel[48]{};
    if (jmaChartObservedAt_[0]) {
      int64_t epoch = 0;
      using namespace tab5::detail;
      if (timestamp(jmaChartObservedAt_, epoch)) epochDateTimeText(epoch, observedTime, sizeof(observedTime));
      snprintf(observationLabel, sizeof(observationLabel), "観測 %s JST",
               observedTime[0] ? observedTime : "--/-- --:--");
    } else strlcpy(observationLabel, "観測時刻 --", sizeof(observationLabel));
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, panel);
    drawFitted(observationLabel, 56, 248, 248);
    if (!jmaChartDrawOk_) {
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_24);
      d.setTextColor(jmaChartFailed_ || jmaChartLoaded_ ? amber : muted, panel);
      smoothfont::drawNative(d, jmaChartLoaded_ ? "天気図を表示できません" :
                   jmaChartFailed_ ? "天気図を取得できません" : "天気図を取得しています", 640, 390);
    }
  }

  void drawJmaChartZoomed() {
    auto& d = platform_.display();
    d.fillScreen(bg);
    jmaChartDrawOk_ = drawJmaChartImage({286, 20, 708, static_cast<int16_t>(screen_.height - 40)});
    d.setTextDatum(lgfx::textdatum_t::middle_center);
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(white, bg);
    drawBoardButton({34, 34, 220, 58}, "戻る", BoardIcon::Back, control, white);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, bg);
    char clock[32]{}, attribution[128]{};
    if (jmaChartObservedAt_[0]) {
      int64_t epoch = 0;
      using namespace tab5::detail;
      if (timestamp(jmaChartObservedAt_, epoch)) epochDateTimeText(epoch, clock, sizeof(clock));
      snprintf(attribution, sizeof(attribution), "観測 %s JST", clock[0] ? clock : "--/-- --:--");
    } else strlcpy(attribution, "観測時刻 --", sizeof(attribution));
    drawFitted(attribution, 30, 116, 238);
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(jmaChartFailed_ ? amber : muted, bg);
    if (!jmaChartLoaded_ || !jmaChartDrawOk_)
      drawWeatherWrapped(jmaChartFailed_ ? "天気図を表示できません" : "天気図を取得しています", 30, 174, 238, 38, 3);
    drawBatteryIndicator(true, true);
  }

  void drawWeather() {
    auto& d = platform_.display();
    d.fillRect(24, 88, 1232, screen_.height - 184, bg);
    drawWeatherTabs();
    if (!weatherLoaded_ && weatherPage_ <= WeatherPage::Daily) {
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_32);
      d.setTextColor(weatherFailed_ ? amber : muted, bg);
      smoothfont::drawNative(d, weatherFailed_ ? "天気を取得できません" : "天気を取得しています", 640, 372);
      return;
    }
    d.setTextDatum(lgfx::textdatum_t::top_left);
    if (weatherPage_ == WeatherPage::JmaOverview) {
      drawJmaOverviewPage();
      return;
    }
    if (weatherPage_ == WeatherPage::JmaChart) {
      drawJmaChartPage();
      return;
    }
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(weather_.status == WeatherData::Status::Unavailable ? amber : muted, bg);
    const char* state = weatherFailed_ ? "再取得に失敗。前回の情報を表示中" :
                        weather_.status == WeatherData::Status::Ok ? "最新" :
                        weather_.status == WeatherData::Status::Partial ? "一部の情報を表示中" : "取得できません";
    smoothfont::drawNative(d, state, 40, 166);
    if (weather_.hasLocation) {
      char observed[32], observedLabel[64];
      epochText(weather_.observedAtEpoch, observed, sizeof(observed));
      snprintf(observedLabel, sizeof(observedLabel), "位置確認 %s JST", observed);
      d.setTextDatum(lgfx::textdatum_t::top_right);
      d.setTextColor(muted, bg);
      smoothfont::drawNative(d, observedLabel, 1238, 166);
    }
    d.setTextDatum(lgfx::textdatum_t::top_left);
    if (weatherPage_ == WeatherPage::Current) {
      d.fillRoundRect(40, 194, 430, 392, 16, panel);
      d.fillRoundRect(492, 194, 746, 392, 16, panel);
      d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white, panel);
      if (weather_.current.valid) {
        drawWeatherIcon(d, 178, 365, 150, weather_.current.weatherCode);
        char temperature[24], humidity[32];
        snprintf(temperature, sizeof(temperature), "%d°", weather_.current.temperatureC);
        snprintf(humidity, sizeof(humidity), "湿度 %d%%", weather_.current.humidityPct);
        d.setFont(&fonts::lgfxJapanGothic_40); d.setTextColor(white, panel);
        smoothfont::drawNative(d, temperature, 280, 300);
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(blue, panel);
        smoothfont::drawNative(d, weatherDescription(weather_.current.weatherCode), 280, 368);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted, panel);
        smoothfont::drawNative(d, humidity, 280, 422);
      char metricsLine[128];
      if (weather_.current.hasWind || weather_.current.hasGust) {
        char wind[24], gust[24];
        if (weather_.current.hasWind)
          snprintf(wind, sizeof(wind), "%.1f m/s %s", weather_.current.windMpsX10 / 10.0,
                   weather_.current.hasWindDirection ? windDirection(weather_.current.windDirectionDeg) : "");
        else strlcpy(wind, "--", sizeof(wind));
        if (weather_.current.hasGust) snprintf(gust, sizeof(gust), "%.1f m/s", weather_.current.gustMpsX10 / 10.0);
        else strlcpy(gust, "--", sizeof(gust));
        snprintf(metricsLine, sizeof(metricsLine), "風 %s　突風 %s", wind, gust);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white, panel);
        drawFitted(metricsLine, 68, 478, 370);
      }
      if (weather_.current.hasFeelsLike || weather_.current.hasPressure) {
        char feels[20], pressure[24];
        if (weather_.current.hasFeelsLike) snprintf(feels, sizeof(feels), "体感 %d°", weather_.current.feelsLikeC);
        else strlcpy(feels, "体感 --", sizeof(feels));
        if (weather_.current.hasPressure) snprintf(pressure, sizeof(pressure), "気圧 %d hPa", weather_.current.pressureHpa);
        else strlcpy(pressure, "気圧 --", sizeof(pressure));
        snprintf(metricsLine, sizeof(metricsLine), "%s　%s", feels, pressure);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white, panel);
        drawFitted(metricsLine, 68, 510, 370);
      }
      if (weather_.current.hasPrecipitation || weather_.hourlyCount) {
        char precipitation[24], probability[24];
        if (weather_.current.hasPrecipitation)
          snprintf(precipitation, sizeof(precipitation), "雨量 %.1f mm", weather_.current.precipitationMmX10 / 10.0);
        else strlcpy(precipitation, "雨量 --", sizeof(precipitation));
        if (weather_.hourlyCount) snprintf(probability, sizeof(probability), "降水確率 %u%%", weather_.hourly[0].precipitationPct);
        else strlcpy(probability, "降水確率 --", sizeof(probability));
        snprintf(metricsLine, sizeof(metricsLine), "%s　%s", precipitation, probability);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white, panel);
        drawFitted(metricsLine, 68, 542, 370);
      }
      } else {
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(muted, panel);
        smoothfont::drawNative(d, "現在の気象情報なし", 72, 358);
      }
      d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(blue, panel);
      smoothfont::drawNative(d, "地域予報", 522, 216);
      if (weather_.jma.valid) {
        char issuedTime[32], issued[48];
        epochText(weather_.jma.issuedAtEpoch, issuedTime, sizeof(issuedTime));
        snprintf(issued, sizeof(issued), "発表 %s JST", issuedTime);
        d.setFont(&fonts::lgfxJapanGothic_16); d.setTextColor(muted, panel);
        drawFitted(weather_.jma.area, 522, 258, 365);
        d.setTextDatum(lgfx::textdatum_t::top_right); drawFitted(issued, 1208, 258, 280);
        d.setTextDatum(lgfx::textdatum_t::top_left);
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white, panel);
        drawWeatherWrapped(weather_.jma.forecast, 522, 300, 680, 30, 3);
      } else {
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(muted, panel);
        smoothfont::drawNative(d, "地域予報を取得できません", 522, 300);
      }
      d.drawFastHLine(522, 414, 686, muted);
      d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(blue, panel);
      smoothfont::drawNative(d, "次の3時間", 522, 424);
      if (weather_.hourlyCount) {
        const uint8_t count = std::min<uint8_t>(3, weather_.hourlyCount);
        for (uint8_t i = 0; i < count; ++i) {
          const auto& hour = weather_.hourly[i];
          const int x = 522 + int(i) * 226;
          d.fillRoundRect(x, 452, 212, 108, 10, control);
          char timeLabel[8], temperature[16], rain[20];
          snprintf(timeLabel, sizeof(timeLabel), "%.*s", 5, hour.time + 11);
          snprintf(temperature, sizeof(temperature), "%d°", hour.temperatureC);
          snprintf(rain, sizeof(rain), "降水 %u%%", unsigned(hour.precipitationPct));
          d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted, control);
          smoothfont::drawNative(d, timeLabel, x + 12, 462);
          drawWeatherIcon(d, x + 42, 524, 50, hour.weatherCode);
          d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white, control);
          drawFitted(temperature, x + 78, 480, 122);
          d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(blue, control);
          drawFitted(rain, x + 78, 516, 122);
        }
      } else {
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted, panel);
        smoothfont::drawNative(d, "時間別予報を取得できません", 522, 468);
      }
    } else if (weatherPage_ == WeatherPage::Hourly) {
      d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white, bg);
      smoothfont::drawNative(d, "時間別予報", 40, 194);
      for (uint8_t i = 0; i < weather_.hourlyCount && i < 8; ++i) {
        const int x = 40 + (i % 4) * 300, y = 236 + (i / 4) * 174;
        const auto& hour = weather_.hourly[i];
        d.fillRoundRect(x, y, 284, 162, 14, panel);
        char timeLabel[8], temperature[20], rain[24];
        snprintf(timeLabel, sizeof(timeLabel), "%.*s", 5, hour.time + 11);
        snprintf(temperature, sizeof(temperature), "%d°", hour.temperatureC);
        snprintf(rain, sizeof(rain), "降水 %d%%", hour.precipitationPct);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted, panel);
        smoothfont::drawNative(d, timeLabel, x + 18, y + 16);
        drawWeatherIcon(d, x + 62, y + 91, 72, hour.weatherCode);
        d.setFont(&fonts::lgfxJapanGothic_32); d.setTextColor(white, panel);
        drawFitted(temperature, x + 112, y + 47, 154);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(blue, panel);
        drawFitted(rain, x + 112, y + 83, 154);
        if (hour.hasHumidity || hour.hasWind) {
          char humidity[24], wind[24];
          strlcpy(humidity, "湿度 --", sizeof(humidity));
          if (hour.hasHumidity) snprintf(humidity, sizeof(humidity), "湿度 %u%%", hour.humidityPct);
          if (hour.hasWind) snprintf(wind, sizeof(wind), "風 %.1f m/s", hour.windMpsX10 / 10.0);
          else strlcpy(wind, "風 --", sizeof(wind));
          d.setTextColor(muted, panel);
          drawFitted(humidity, x + 112, y + 111, 154);
          drawFitted(wind, x + 112, y + 135, 154);
        } else {
          d.setTextColor(muted, panel);
          drawFitted(weatherDescription(hour.weatherCode), x + 112, y + 111, 154);
        }
      }
      if (!weather_.hourlyCount) { d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(muted, bg); smoothfont::drawNative(d, "時間予報はありません", 40, 280); }
    } else {
      d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white, bg);
      smoothfont::drawNative(d, "週間予報", 40, 194);
      for (uint8_t i = 0; i < weather_.dailyCount && i < 5; ++i) {
        const int x = 40 + i * 240;
        const auto& day = weather_.daily[i];
        d.fillRoundRect(x, 236, 224, 344, 14, panel);
        char dateText[8], temperature[32], rain[24];
        snprintf(dateText, sizeof(dateText), "%c%c/%c%c", day.date[5], day.date[6], day.date[8], day.date[9]);
        snprintf(temperature, sizeof(temperature), "%d°  /  %d°", day.maxC, day.minC);
        snprintf(rain, sizeof(rain), "降水 %d%%", day.precipitationPct);
        d.setTextDatum(lgfx::textdatum_t::middle_center);
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white, panel);
        smoothfont::drawNative(d, dateText, x + 112, 272);
        drawWeatherIcon(d, x + 112, 365, 116, day.weatherCode);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(blue, panel);
        drawFitted(weatherDescription(day.weatherCode), x + 112, 440, 188);
        d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white, panel);
        drawFitted(temperature, x + 112, 486, 208);
        d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(blue, panel);
        drawFitted(rain, x + 112, 522, 208);
        if (day.hasMaxWind) {
          char wind[28];
          snprintf(wind, sizeof(wind), "最大風速 %.1f m/s", day.maxWindMpsX10 / 10.0);
          d.setTextColor(muted, panel);
          drawFitted(wind, x + 112, 550, 208);
        }
      }
      if (!weather_.dailyCount) { d.setTextDatum(lgfx::textdatum_t::top_left); d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(muted, bg); smoothfont::drawNative(d, "週間予報はありません", 40, 280); }
    }
  }
  void drawWeatherOverview() {
    auto& d=platform_.display();
    d.fillRect(24,88,1232,screen_.height - 184,bg);
    const auto current = screen_.weatherOverviewCard(false);
    d.fillRoundRect(current.x,current.y,current.w,current.h,18,panel);
    const auto upcoming = screen_.weatherOverviewCard(true);
    d.fillRoundRect(upcoming.x,upcoming.y,upcoming.w,upcoming.h,18,panel);
    d.setTextDatum(lgfx::textdatum_t::top_left); d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted,panel);
    drawFitted(weather_.location[0]?weather_.location:"現在地",64,128,500);
    if (!weatherLoaded_) {
      d.setTextDatum(lgfx::textdatum_t::middle_center); d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(weatherFailed_?amber:muted,panel); smoothfont::drawNative(d, weatherFailed_?"天気を取得できません":"天気を取得中",324,340);
      return;
    }
    if (weather_.current.valid) {
      drawWeatherIcon(d,186,300,170,weather_.current.weatherCode);
      char temp[20]; snprintf(temp,sizeof(temp),"%d°",weather_.current.temperatureC);
      d.setFont(&fonts::lgfxJapanGothic_40); d.setTextColor(white,panel); smoothfont::drawNative(d, temp,310,232);
      d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(blue,panel); smoothfont::drawNative(d, weatherDescription(weather_.current.weatherCode),310,304);
      struct Metric { const char* label; char value[24]; uint16_t color; } metrics[4]={{"湿度",{0},0},{"風",{0},0},{"体感",{0},0},{"雨量",{0},0}};
      snprintf(metrics[0].value,sizeof(metrics[0].value),"%d%%",weather_.current.humidityPct); metrics[0].color=blue;
      if(weather_.current.hasWind) snprintf(metrics[1].value,sizeof(metrics[1].value),"%.1f m/s",weather_.current.windMpsX10/10.0); else strlcpy(metrics[1].value,"—",sizeof(metrics[1].value)); metrics[1].color=green;
      if(weather_.current.hasFeelsLike) snprintf(metrics[2].value,sizeof(metrics[2].value),"%d°",weather_.current.feelsLikeC); else strlcpy(metrics[2].value,"—",sizeof(metrics[2].value)); metrics[2].color=amber;
      if(weather_.current.hasPrecipitation) snprintf(metrics[3].value,sizeof(metrics[3].value),"%.1f mm",weather_.current.precipitationMmX10/10.0); else strlcpy(metrics[3].value,"—",sizeof(metrics[3].value)); metrics[3].color=blue;
      for(int i=0;i<4;++i) { const int x=64+(i%2)*260,y=404+(i/2)*72; d.fillRoundRect(x,y,244,58,10,control); d.setFont(&fonts::lgfxJapanGothic_16); d.setTextColor(muted,control); smoothfont::drawNative(d, metrics[i].label,x+12,y+7); d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(metrics[i].color,control); smoothfont::drawNative(d, metrics[i].value,x+12,y+27); }
    } else { d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(muted,panel); smoothfont::drawNative(d, "現在の観測値なし",66,300); }
    d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(white,panel); smoothfont::drawNative(d, "次の時間別予報",650,128);
    if(weather_.hourlyCount) for(uint8_t i=0;i<std::min<uint8_t>(6,weather_.hourlyCount);++i) {
      const auto& hour=weather_.hourly[i]; const int x=650+(i%3)*184,y=174+(i/3)*176;
      d.fillRoundRect(x,y,168,154,12,control);
      char timeLabel[8],temp[16],rain[20]; snprintf(timeLabel,sizeof(timeLabel),"%.*s",5,hour.time+11); snprintf(temp,sizeof(temp),"%d°",hour.temperatureC); snprintf(rain,sizeof(rain),"雨 %u%%",unsigned(hour.precipitationPct));
      d.setFont(&fonts::lgfxJapanGothic_20); d.setTextColor(muted,control); smoothfont::drawNative(d, timeLabel,x+14,y+12);
      drawWeatherIcon(d,x+84,y+72,70,hour.weatherCode);
      d.setFont(&fonts::lgfxJapanGothic_24); d.setTextColor(white,control); smoothfont::drawNative(d, temp,x+14,y+104);
      d.setFont(&fonts::lgfxJapanGothic_16); d.setTextColor(blue,control); smoothfont::drawNative(d, rain,x+14,y+132);
    }
    d.setTextDatum(lgfx::textdatum_t::top_left); d.setFont(&fonts::lgfxJapanGothic_16); d.setTextColor(muted,bg);
    smoothfont::drawNative(d, "カードをタップして詳細を表示",44,screen_.height - 126);
  }

  void drawFavoritesPage() {
    auto& d = platform_.display();
    d.fillRect(24, 96, 1232, screen_.height - 176, bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_32);
    d.setTextColor(white, bg);
    smoothfont::drawNative(d, favoritePage_ == FavoritePage::Search ? "銘柄を検索" :
                 favoritePage_ == FavoritePage::Results ? "検索結果" :
                 favoritePage_ == FavoritePage::Detail ? "お気に入り" : "お気に入り", 40, 104);
    if (favoriteWork_ != FavoriteWork::None) {
      d.setFont(&fonts::lgfxJapanGothic_20);
      d.setTextColor(muted, bg);
      smoothfont::drawNative(d, "取得中...", 360, 116);
    }
    if (favoritePage_ == FavoritePage::Search) {
      d.fillRoundRect(40, 158, 900, 64, 10, panel);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(white, panel);
      smoothfont::drawNative(d, favoriteQuery_[0] ? favoriteQuery_ : "ティッカーを入力", 58, 172);
      static const char* keys[] = {"1234567890", "QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM.-_"};
      for (int row = 0; row < 4; ++row) {
        const int count = std::strlen(keys[row]);
        const int width = 76;
        const int left = (1280 - count * width) / 2;
        for (int col = 0; col < count; ++col) {
          const int x = left + col * width;
          const int y = 246 + row * 66;
          d.fillRoundRect(x, y, width - 8, 56, 8, control);
          d.setTextDatum(lgfx::textdatum_t::middle_center);
          d.setFont(&fonts::lgfxJapanGothic_24);
          d.setTextColor(white, control);
          smoothfont::drawNative(d, String(keys[row][col]).c_str(), x + (width - 8) / 2, y + 28);
        }
      }
      drawBoardButton({940,158,286,64}, "検索", BoardIcon::None, selectedControl, bg);
      drawBoardButton(screen_.bottomAligned({940,560,132,56}), "消去", BoardIcon::Erase, control, white);
      drawBoardButton(screen_.bottomAligned({1080,560,146,56}), "戻る", BoardIcon::Back, control, white);
      drawBoardButton({400,510,480,40}, "空白", BoardIcon::None, control, white);
      drawBoardButton({900,510,100,40}, "⌫", BoardIcon::Erase, control, white);
    } else {
      const auto& data = favoritePage_ == FavoritePage::Results ? tickerResults_ : favorites_;
      {
        const uint8_t page = favoritePage_ == FavoritePage::Results ? tickerResultsPage_ : favoriteListPage_;
        const uint8_t perPage = screen_.favoriteRows(favoritePage_ == FavoritePage::Results);
        const uint8_t pages = std::max<uint8_t>(1, (data.count + perPage - 1) / perPage);
        const uint8_t first = page * perPage;
        const uint8_t shown = std::min<uint8_t>(perPage, data.count > first ? data.count - first : 0);
        for (uint8_t row = 0; row < shown; ++row) {
          const uint8_t i = first + row;
          const bool resultRow = favoritePage_ == FavoritePage::Results;
          const auto rect = screen_.favoriteRow(row, resultRow);
          const int y = rect.y;
          d.fillRoundRect(rect.x, y, rect.w, rect.h, 8, panel);
          d.setTextDatum(lgfx::textdatum_t::top_left);
          d.setFont(resultRow ? &fonts::lgfxJapanGothic_20 : &fonts::lgfxJapanGothic_16);
          d.setTextColor(white, panel);
          drawFitted(data.items[i].ticker, 58, y + (resultRow ? 8 : 7), 190);
          d.setFont(resultRow ? &fonts::lgfxJapanGothic_24 : &fonts::lgfxJapanGothic_20);
          drawClipped(data.items[i].name, 260, y + (resultRow ? 8 : 7), resultRow ? 740 : 460);
          if (resultRow) {
            drawBoardButton({1060,static_cast<int16_t>(y + 1),150,40}, "追加", BoardIcon::Star, control, white);
          } else {
            const FavoriteSummaryItem* summary = nullptr;
            for (uint8_t q = 0; q < favoriteSummary_.count; ++q)
              if (!std::strcmp(favoriteSummary_.items[q].ticker, data.items[i].ticker)) {
                summary = &favoriteSummary_.items[q]; break;
              }
            char value[40];
            if (summary && summary->hasPrice) priceText(summary->priceE4, value, sizeof(value));
            else strlcpy(value, "—", sizeof(value));
            d.setTextDatum(lgfx::textdatum_t::top_right);
            d.setFont(&fonts::lgfxJapanGothic_20);
            d.setTextColor(white, panel);
            drawFitted(value, 1010, y + 5, 210);
            if (summary && summary->hasChange) {
              char change[24];
              snprintf(change, sizeof(change), "%+.2f%%", summary->changeBp / 100.0);
              d.setFont(&fonts::lgfxJapanGothic_20);
              d.setTextColor(changeColor(summary->changeBp, std::strcmp(summary->ticker, "VIX.INDX") == 0, muted), panel);
              drawFitted(change, 1210, y + 5, 150);
            }
            if (summary) {
              d.setTextDatum(lgfx::textdatum_t::top_left);
              d.setFont(&fonts::lgfxJapanGothic_16);
              d.setTextColor(summary->quality == 1 ? amber : muted, panel);
              char freshness[48];
              favoriteSummaryTimeText(*summary, freshness, sizeof(freshness));
              drawFitted(freshness, 780, y + 35, 220);
            }
          }
        }
        if (!data.count) {
          d.setTextColor(muted, bg);
          smoothfont::drawNative(d, favoriteWork_ != FavoriteWork::None ? "検索中..." :
                       favoritePage_ == FavoritePage::Results ? "一致する銘柄がありません" :
                       "登録した銘柄はありません", 48, 180);
        }
        drawBoardButton(screen_.bottomAligned({40,560,208,64}), "銘柄検索", BoardIcon::Search, selectedControl, bg);
        if (pages > 1) {
          drawBoardButton(screen_.bottomAligned({264,560,108,64}), "前へ", BoardIcon::Back, control, white);
          drawBoardButton(screen_.bottomAligned({384,560,108,64}), "次へ", BoardIcon::Compare, control, white);
          d.setFont(&fonts::lgfxJapanGothic_16);
          d.setTextColor(muted, bg);
          char pageLabel[16];
          snprintf(pageLabel, sizeof(pageLabel), "%u / %u", unsigned(page + 1), unsigned(pages));
          smoothfont::drawNative(d, pageLabel, 506, screen_.height - 140);
        }
        drawBoardButton(screen_.bottomAligned({1040,560,216,64}), "戻る", BoardIcon::Back, control, white);
      }
    }
  }

  void drawFavoriteDetailControls() {
    drawBoardButton(screen_.footer(tab5::automatic), "一覧へ", BoardIcon::Back, control, white);
    drawBoardButton(screen_.footer(tab5::period5), "5日", BoardIcon::Range, period_ == 5 ? selectedControl : control,
                    period_ == 5 ? bg : white);
    drawBoardButton(screen_.footer(tab5::period20), "20日", BoardIcon::Range, period_ == 20 ? selectedControl : control,
                    period_ == 20 ? bg : white);
    drawBoardButton(screen_.footer(tab5::period60), "60日", BoardIcon::Range, period_ == 60 ? selectedControl : control,
                    period_ == 60 ? bg : white);
    drawBoardButton(screen_.footer(tab5::refresh), "再取得", BoardIcon::Refresh, control, white);
    if (favoriteDetailFromBoard_) {
      const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
      const int favoritePages = favorites_.count ? (favorites_.count + 4) / 5 : 0;
      const int totalPages = std::max(1, marketPages + favoritePages);
      char pageLabel[40];
      if (page_ < marketPages)
        snprintf(pageLabel, sizeof(pageLabel), "比較 %d/%d", page_ + 1, totalPages);
      else
        snprintf(pageLabel, sizeof(pageLabel), "お気に入り %d/%d", page_ + 1, totalPages);
      drawBoardButton(screen_.footer(tab5::pages), pageLabel, BoardIcon::Compare, control, white);
      drawBoardButton(screen_.footer(tab5::favorites), "一覧へ", BoardIcon::Back, control, white);
    } else {
      drawBoardButton(screen_.footer(tab5::pages), "お気に入り", BoardIcon::Star, control, white);
      drawBoardButton(screen_.footer(tab5::favorites), "削除", BoardIcon::Erase, control, white);
    }
    drawBoardButton(screen_.footer(tab5::diagnostic), "端末情報", BoardIcon::Info, control, white);
  }

  void drawBoardButton(tab5::Rect rect, const char* label, BoardIcon icon, uint16_t fill,
                       uint16_t ink) {
    auto& d = platform_.displayRegion(rect.x, rect.y, rect.w, rect.h);
    constexpr int iconInset = 12;
    constexpr int labelInset = 40;
    constexpr int rightInset = 10;
    const int centerY = rect.y + rect.h / 2;
    d.fillRoundRect(rect.x, rect.y, rect.w, rect.h, 12, fill);
    drawBoardIcon(d, icon, rect.x + iconInset, centerY - 10, ink);
    d.setTextDatum(lgfx::textdatum_t::middle_center);
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(ink, fill);
    const int labelWidth = rect.w - labelInset - rightInset;
    d.setClipRect(rect.x + labelInset, rect.y, labelWidth, rect.h);
    drawFitted(d, label, rect.x + labelInset + labelWidth / 2, centerY, labelWidth);
    d.clearClipRect();
  }

  void drawAutomaticControl() {
    char peekLabel[24];
    const auto seconds = (selection_.peekRemainingMs(millis()) + 999u) / 1000u;
    snprintf(peekLabel, sizeof(peekLabel), "自動へ %lu秒", static_cast<unsigned long>(seconds));
    const bool automatic = selection_.mode() == tab5::Mode::Auto;
    const char* label = selection_.mode() == tab5::Mode::Peek ? peekLabel : "自動";
    drawBoardButton(screen_.footer(tab5::automatic), label, BoardIcon::Auto,
                    automatic ? selectedControl : control, automatic ? bg : white);
  }

  void drawControls() {
    drawAutomaticControl();
    drawBoardButton(screen_.footer(tab5::period5), "5日", BoardIcon::Range,
                    period_ == 5 ? selectedControl : control, period_ == 5 ? bg : white);
    drawBoardButton(screen_.footer(tab5::period20), "20日", BoardIcon::Range,
                    period_ == 20 ? selectedControl : control, period_ == 20 ? bg : white);
    drawBoardButton(screen_.footer(tab5::period60), "60日", BoardIcon::Range,
                    period_ == 60 ? selectedControl : control, period_ == 60 ? bg : white);
    drawBoardButton(screen_.footer(tab5::refresh), "再取得", BoardIcon::Refresh, control, white);
    const auto rows = tab5::visibleRows(selection_.current(), board_.extraUS);
    const int marketPages = std::max(1, rows.pageCount());
    const int favoritePages = std::max(1, (favorites_.count + 4) / 5);
    const int totalPages = marketPages + (favorites_.count ? favoritePages : 0);
    char pageLabel[40];
    if (page_ < marketPages)
      snprintf(pageLabel, sizeof(pageLabel), "比較 %d/%d", page_ + 1, totalPages);
    else
      snprintf(pageLabel, sizeof(pageLabel), "お気に入り %d/%d", page_ + 1, totalPages);
    drawBoardButton(screen_.footer(tab5::pages), pageLabel, BoardIcon::Compare, control, white);
    drawBoardButton(screen_.footer(tab5::favorites), "お気に入り", BoardIcon::Star, control, white);
    drawBoardButton(screen_.footer(tab5::diagnostic), "端末情報", BoardIcon::Info, control, white);
  }

  void drawWeatherControls() {
    auto& d = platform_.display();
    d.fillRect(24, screen_.height - 90, 1232, 80, bg);
    drawBoardButton(screen_.footer(tab5::refresh), "天気を更新", BoardIcon::Refresh, control, white);
    drawBoardButton(screen_.footer(tab5::diagnostic), "端末情報", BoardIcon::Info, control, white);
  }
  void drawTrafficControls() {
    auto& d = platform_.display();
    d.fillRect(24, screen_.height - 90, 1232, 80, bg);
    if (trafficPage_ != TrafficPage::Overview) {
      drawBoardButton(screen_.footer(trafficBack), "戻る", BoardIcon::Back, control, white);
      const int pages = trafficPageCount();
      drawBoardButton(screen_.footer(trafficPrevious), "前へ", BoardIcon::Back, control, trafficListPage_ ? white : muted);
      drawBoardButton(screen_.footer(trafficNext), "次へ", BoardIcon::Compare, control,
                      trafficListPage_ + 1 < pages ? white : muted);
      char page[24];
      snprintf(page, sizeof(page), "%d / %d", std::min<int>(trafficListPage_ + 1, pages), pages);
      d.setTextDatum(lgfx::textdatum_t::middle_center);
      d.setFont(&fonts::lgfxJapanGothic_28);
      d.setTextColor(white, bg);
      drawFitted(page, 756, screen_.height - 48, 150);
    }
    drawBoardButton(screen_.footer(tab5::diagnostic), "端末情報", BoardIcon::Info, control, white);
  }
  void drawSetup() {
    auto& d = platform_.display();
    d.fillScreen(bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setTextColor(white, bg);
    d.setFont(&fonts::lgfxJapanGothic_32);
    smoothfont::drawNative(d, "Miruba  初期設定", 32, 40);
    d.setFont(&fonts::lgfxJapanGothic_24);
    smoothfont::drawNative(d, "Wi-Fiと本番APIの初期設定", 32, 138);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, bg);
    if (setupHelp_) {
      smoothfont::drawNative(d, "Wi-Fiを選んだ後、MacからUSB-Cで接続先と端末トークンを登録します。", 32, 215);
      smoothfont::drawNative(d, "すでに設定したWi-Fiはそのまま使えます。", 32, 270);
    } else {
      smoothfont::drawNative(d, "Wi-Fiを選び、端末の画面からパスワードを入力してください。", 32, 215);
      smoothfont::drawNative(d, "接続後に日本時間へ同期します。相場表示には端末登録が必要です。", 32, 270);
    }
    const auto setupButton = screen_.bottomAligned(setupButton_);
    d.drawRoundRect(setupButton.x, setupButton.y, setupButton.w, setupButton.h, 10, muted);
    d.setTextColor(white, bg);
    smoothfont::drawNative(d, setupHelp_ ? "戻る" : "USB設定の手順", 58, setupButton.y + 24);
    if (networkTask_) {
      const auto entry = screen_.footer(WifiSettings::Entry);
      d.drawRoundRect(entry.x, entry.y, entry.w, entry.h, 9, muted);
      smoothfont::drawNative(d, "Wi-Fi設定", entry.x + 42, entry.y + 18);
    }
    drawSetupStatus();
  }
  void drawSetupStatus() {
    auto& d = platform_.display();
    d.fillRect(32, 382, 1216, 96, bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, bg);
    const bool connected = WiFi.status() == WL_CONNECTED;
    smoothfont::drawNative(d, connected ? "Wi-Fi 接続済み" : "Wi-Fi 未接続", 32, 394);
    struct tm local{};
    if (synchronizedTime(local)) {
      char clock[32];
      snprintf(clock, sizeof(clock), "%02d:%02d:%02d JST", local.tm_hour, local.tm_min, local.tm_sec);
      smoothfont::drawNative(d, clock, 32, 440);
    } else if (connected) {
      smoothfont::drawNative(d, "NTPで時刻を同期中", 32, 440);
    }
  }
  void drawSetupClock() {
    auto& d = platform_.displayRegion(32, 432, 300, 40);
    d.fillRect(32, 432, 300, 40, bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, bg);
    struct tm local{};
    if (synchronizedTime(local)) {
      char clock[32];
      snprintf(clock, sizeof(clock), "%02d:%02d:%02d JST", local.tm_hour, local.tm_min, local.tm_sec);
      smoothfont::drawNative(d, clock, 32, 440);
    } else if (WiFi.status() == WL_CONNECTED) {
      smoothfont::drawNative(d, "NTPで時刻を同期中", 32, 440);
    }
  }
  void drawDiagnosticUptime() {
    auto& d = platform_.displayRegion(56, 115, 800, 36);
    d.fillRect(56, 115, 800, 36, panel);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(white, panel);
    char line[64];
    snprintf(line, sizeof(line), "FW %s     稼働時間 %lu秒", firmwareVersion, static_cast<unsigned long>(millis() / 1000));
    drawFitted(d, line, 56, 115, 800);
  }
  void drawQualitySamples(lgfx::LGFXBase& d) {
    constexpr int sampleWidth = 344, sampleHeight = 32;
    const std::vector<render::Stop> stops{{0, {0.05f, 0.09f, 0.15f}},
                                          {1, {0.40f, 0.65f, 0.90f}}};
    lgfx::rgb565_t plain[sampleWidth], dithered[4][sampleWidth];
    for (int px = 0; px < sampleWidth; ++px) {
      const auto color = render::sample(stops, float(px) / (sampleWidth - 1));
      plain[px] = render::rgb565(color, px, 0, false);
      for (int phase = 0; phase < 4; ++phase)
        dithered[phase][px] = render::rgb565(color, 424 + px, 534 + phase);
    }
    for (int py = 0; py < sampleHeight; ++py) {
      d.pushImage(56, 534 + py, sampleWidth, 1, plain);
      d.pushImage(424, 534 + py, sampleWidth, 1, dithered[py & 3]);
    }
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setTextColor(muted, bg);
    d.setFont(&fonts::lgfxJapanGothic_16);
    smoothfont::drawNative(d, "RGB565", 56, 510);
    smoothfont::drawNative(d, "ディザリング", 424, 510);
    smoothfont::drawNative(d, "Alpha / AA", 794, 510);
    const render::Color base{0.15f, 0.24f, 0.36f};
    for (int i = 0; i < 5; ++i) {
      const render::Color overlay{0.53f, 0.8f, 1.0f, i / 4.0f};
      d.fillRect(794 + i * 34, 534, 34, sampleHeight,
                 render::rgb565(render::over(overlay, base), 0, 0, false));
    }
    d.drawWideLine(990, 560, 1060, 536, 1.5f, blue);
    d.fillSmoothCircle(1090, 550, 11, green);
    drawBoardIcon(d, BoardIcon::Market, 1120, 540, white);
    d.setFont(&fonts::lgfxJapanGothic_16);
    d.setTextColor(white, bg);
    d.drawString("日本語  12,345.67  +1.23%", 56, 580);
    drawFitted(d, "日本語  12,345.67  +1.23%", 424, 580, 344);
  }
  void drawDiagnostic() {
    auto& d = platform_.display();
    d.fillScreen(bg);
    d.setTextDatum(lgfx::textdatum_t::top_left);
    d.setTextColor(white, bg);
    d.setFont(&fonts::lgfxJapanGothic_32);
    smoothfont::drawNative(d, "端末情報", 32, 30);
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(muted, bg);
    smoothfont::drawNative(d, "Miruba Terminal", 232, 36);
    d.fillRoundRect(32, 96, 1216, 250, 16, panel);
    drawDiagnosticUptime();
    d.setFont(&fonts::lgfxJapanGothic_24);
    d.setTextColor(white, panel);
    char line[160];
    snprintf(line, sizeof(line), "Wi-Fi %s   API %s",
             WiFi.status() == WL_CONNECTED ? "connected" : "offline",
             configured_ ? status_ : "not configured");
    drawFitted(line, 56, 178, 1150);
    snprintf(line, sizeof(line), "選択中  %s", name(selection_.current()));
    drawFitted(line, 56, 240, 1150);
    d.setFont(&fonts::lgfxJapanGothic_20);
    snprintf(line, sizeof(line), "描画 %lu ms  最大 %lu ms  チャート キャッシュ %lu/%lu",
             static_cast<unsigned long>(redrawTiming_.last / 1000),
             static_cast<unsigned long>(redrawTiming_.maximum / 1000),
             static_cast<unsigned long>(chartHits_), static_cast<unsigned long>(chartHits_ + chartMisses_));
    drawFitted(line, 56, 287, 1150);
    d.setFont(&fonts::lgfxJapanGothic_20);
    d.setTextColor(muted, bg);
    drawFitted("地点名 HeartRails Geo API", 56, 375, 1150);
    drawFitted("出典：「位置参照情報ダウンロードサービス」（国土交通省）を加工して作成", 56, 410, 1150);
    drawFitted(clearPending_ ? "USB設定を5秒長押しして設定を消去" : "パスワードと端末トークンは画面・ログに表示しません。", 56, 460, 1150);
    drawQualitySamples(d);
    drawBoardButton(screen_.footer(tab5::diagnostic), "戻る", BoardIcon::Back, control, white);
    drawBoardButton(screen_.footer(tab5::refresh), clearPending_ ? "長押し" : "USB設定", clearPending_ ? BoardIcon::Erase : BoardIcon::Info, control, white);
    if (configured_ && networkTask_ && !clearPending_) {
      drawBoardButton(screen_.footer(WifiSettings::Entry), "Wi-Fi設定", BoardIcon::Wifi, control, white);
    }
  }
  void redraw() {
    RenderTimer timer{redrawTiming_};
    drawnLoading_ = loadingMarker();
    DrawLayout layout = wifiSettings_.page != WifiSettings::Page::Closed ? DrawLayout::Wifi :
                        !configured_ ? DrawLayout::Setup : diagnostic_ ? DrawLayout::Diagnostic :
                        trafficMode_ ? DrawLayout::Traffic : weatherMode_ ?
                          (jmaChartZoomed_ && weatherPage_ == WeatherPage::JmaChart ? DrawLayout::WeatherZoom : weatherOverview_ ? DrawLayout::WeatherOverview : DrawLayout::Weather) :
                        favoritePage_ == FavoritePage::Detail ? DrawLayout::FavoriteDetail :
                        favoritePage_ != FavoritePage::Closed ? DrawLayout::FavoriteModal : DrawLayout::Board;
    if (layout != lastDrawLayout_) {
      platform_.display().fillRect(0, 80, platform_.display().width(), platform_.display().height() - 80, bg);
      lastDrawLayout_ = layout;
    }
    if (wifiSettings_.page != WifiSettings::Page::Closed) {
      wifiSettings_.draw(platform_.display());
      return;
    }
    if (!configured_) {
      drawSetup();
      return;
    }
    if (diagnostic_) {
      drawDiagnostic();
      return;
    }
    if (trafficMode_) {
      drawHeader(); drawTraffic(); drawTrafficControls(); drawLoadingMarker(millis(), true); return;
    }
    if (weatherMode_) {
      if (jmaChartZoomed_ && weatherPage_ == WeatherPage::JmaChart) {
        drawJmaChartZoomed();
        return;
      }
      drawHeader();
      if (weatherOverview_) drawWeatherOverview(); else drawWeather();
      drawWeatherControls();
      drawLoadingMarker(millis(), true);
      return;
    }
    if (favoritePage_ == FavoritePage::Detail) {
      drawHeader();
      drawMain();
      drawRows();
      drawFavoriteDetailControls();
      drawLoadingMarker(millis(), true);
      return;
    }
    if (favoritePage_ != FavoritePage::Closed) {
      drawHeader();
      drawFavoritesPage();
      drawLoadingMarker(millis(), true);
      return;
    }
    drawHeader();
    drawMain();
    drawRows();
    drawControls();
    drawLoadingMarker(millis(), true);
  }

  void requestTraffic() {
    if (configMutex_) xSemaphoreTake(configMutex_, portMAX_DELAY);
    trafficGeneration_ = favoriteRequestGeneration_.fetch_add(1) + 1;
    favoriteWork_ = FavoriteWork::TrafficIncidents;
    trafficIncidentNextFetchAt_ = 0;
    favoriteRequestTicker_[0] = 0;
    trafficVisibleRequested_ = true;
    favoriteWorkRequested_ = favoriteWork_;
    if (configMutex_) xSemaphoreGive(configMutex_);
  }
  void requestVisibleTraffic() {
    trafficVisibleRequested_ = true;
    if (favoriteFetchInFlight_.load() == FavoriteWork::TrafficIncidents ||
        favoriteWorkRequested_.load() == FavoriteWork::TrafficIncidents) return;
    if (trafficIncidentNextFetchAt_ && static_cast<int32_t>(trafficIncidentNextFetchAt_ - millis()) > 0) {
      trafficIncidentWaiting_ = !trafficData().common.valid || trafficIncidentWaiting_;
      return;
    }
    requestTraffic();
  }
  void updateBrightness(uint32_t now) {
    struct tm local{};
    const bool clockReady = synchronizedTime(local);
    if (wakeUntil_ && static_cast<int32_t>(now - wakeUntil_) >= 0)
      wakeUntil_ = 0;
    const bool nightHours = clockReady && (local.tm_hour >= 23 || local.tm_hour < 7);
    dimmed_ = dim_ && nightHours && !wakeUntil_;
    const int target = dimmed_ ? std::min(brightness_, 24) : brightness_;
    if (target != appliedBrightness_) {
      platform_.setBrightness(target);
      appliedBrightness_ = target;
    }
  }
  void makeNonce(uint32_t now) {
    for (int i = 0; i < 16; ++i)
      snprintf(nonce_ + i * 2, 3, "%02x", unsigned(esp_random() & 0xff));
    nonce_[32] = 0;
    nonceAt_ = now;
  }
  void clearInput() {
    volatile char* p = inputLine_;
    for (size_t i = 0; i < sizeof(inputLine_); ++i)
      p[i] = 0;
    inputLength_ = 0;
    inputOverflow_ = false;
  }
  void serialReply(const char* code) { platform_.serial().printf("TAB5 ERR %s\n", code); }
  bool acceptSet(uint32_t now) {
    if (inputOverflow_ || (configured_ && !usbWindow_) || !nonce_[0] || now - nonceAt_ > 60000 ||
        wifiWork_ != WifiWork::Idle)
      return false;
    const bool endpointOnly = std::strncmp(inputLine_, "SET_API ", 8) == 0;
    const char* prefix = endpointOnly ? "SET_API " : "SET ";
    const size_t prefixLength = std::strlen(prefix);
    const size_t payloadOffset = prefixLength + 33;
    if (inputLength_ <= payloadOffset || std::memcmp(inputLine_, prefix, prefixLength) != 0)
      return false;
    if (std::memcmp(inputLine_ + prefixLength, nonce_, 32) != 0 || inputLine_[payloadOffset - 1] != ' ')
      return false;
    char* encoded = inputLine_ + payloadOffset;
    size_t encodedLength = std::strlen(encoded);
    if (!encodedLength || encodedLength > 1920 || encodedLength % 4 == 1)
      return false;
    for (size_t i = 0; i < encodedLength; ++i) {
      if (encoded[i] == '-')
        encoded[i] = '+';
      else if (encoded[i] == '_')
        encoded[i] = '/';
      else if (!isalnum(static_cast<unsigned char>(encoded[i])))
        return false;
    }
    memcpy(encodedPayload_, encoded, encodedLength);
    size_t pad = (4 - encodedLength % 4) % 4;
    while (pad--)
      encodedPayload_[encodedLength++] = '=';
    encodedPayload_[encodedLength] = 0;
    size_t decoded = 0;
    if (mbedtls_base64_decode(jsonPayload_, sizeof(jsonPayload_) - 1, &decoded,
                              reinterpret_cast<const uint8_t*>(encodedPayload_), encodedLength) != 0 ||
        decoded > ConfigStore::PayloadLimit) {
      volatile uint8_t* wipePayload = jsonPayload_;
      for (size_t i = 0; i < sizeof(jsonPayload_); ++i)
        wipePayload[i] = 0;
      volatile char* wipeEncoded = encodedPayload_;
      for (size_t i = 0; i < sizeof(encodedPayload_); ++i)
        wipeEncoded[i] = 0;
      platform_.serial().println("TAB5 ERR FORMAT");
      return true;
    }
    DeviceConfig candidate;
    const auto saved = endpointOnly ? configStore_.saveEndpoint(jsonPayload_, decoded, config_, candidate)
                                    : configStore_.save(jsonPayload_, decoded, candidate);
    volatile uint8_t* wipePayload = jsonPayload_;
    for (size_t i = 0; i < sizeof(jsonPayload_); ++i)
      wipePayload[i] = 0;
    volatile char* wipeEncoded = encodedPayload_;
    for (size_t i = 0; i < sizeof(encodedPayload_); ++i)
      wipeEncoded[i] = 0;
    if (saved != ConfigStore::Save::OK) {
      serialReply(saved == ConfigStore::Save::Storage ? "STORAGE" : "INVALID");
      return true;
    }
    publishConfig(candidate);
    volatile uint8_t* secret = reinterpret_cast<volatile uint8_t*>(&candidate);
    for (size_t i = 0; i < sizeof(candidate); ++i)
      secret[i] = 0;
    usbWindow_ = false;
    nonce_[0] = 0;
    clearPending_ = false;
    wifiSettings_.clearPassword();
    wifiSettings_.page = WifiSettings::Page::Closed;
    platform_.serial().println("TAB5 OK 1");
    strcpy(status_, "CONFIGURED");
    diagnostic_ = false;
    redraw();
    return true;
  }
  bool acceptClear(uint32_t now) {
    if (!usbWindow_ || !nonce_[0] || now - nonceAt_ > 60000 || inputOverflow_ || inputLength_ != 38 ||
        std::memcmp(inputLine_, "CLEAR ", 6) != 0 || std::memcmp(inputLine_ + 6, nonce_, 32) != 0)
      return false;
    clearPending_ = true;
    clearHolding_ = false;
    drawDiagnostic();
    return true;
  }
  void finishClear() {
    if (!configStore_.clear()) {
      platform_.serial().println("TAB5 ERR STORAGE");
      clearPending_ = false;
      clearHolding_ = false;
      return;
    }
    clearPublishedConfig();
    clearPending_ = false;
    clearHolding_ = false;
    usbWindow_ = false;
    nonce_[0] = 0;
    platform_.serial().println("TAB5 OK 1");
    strcpy(status_, "CONFIG REQUIRED");
    setupHelp_ = false;
    if (networkTask_)
      openWifiSettings();
    redraw();
  }
  void serviceUSB(uint32_t now) {
    if ((!configured_ || usbWindow_) && (!lastReady_ || now - lastReady_ >= 1000)) {
      if (!nonce_[0] || now - nonceAt_ > 60000)
        makeNonce(now);
      platform_.serial().printf("TAB5 READY 1 %s\n", nonce_);
      lastReady_ = now;
    }
    if (inputLength_ && now - lastSerialByte_ > 5000) {
      clearInput();
      serialReply("TIMEOUT");
    }
    for (int i = 0; i < 256 && platform_.serial().available(); ++i) {
      int c = platform_.serial().read();
      if (c < 0)
        break;
      lastSerialByte_ = now;
      if (c == '\r')
        continue;
      if (c == '\n') {
        inputLine_[inputLength_] = 0;
        if (!inputOverflow_ && std::strcmp(inputLine_, "NETWORK_STATUS") == 0) {
          platform_.serial().printf("TAB5 NETWORK uptime_s=%lu reset=%u network_restart=%u reconnects=%u wifi=%s api=\"%s\" focus=%s fw=%s loop_stack_min=%lu internal_free=%lu internal_largest=%lu\n",
                        static_cast<unsigned long>(now / 1000u), unsigned(esp_reset_reason()),
                        unsigned(restartedForNetwork_), networkReconnects_.load(),
                        WiFi.status() == WL_CONNECTED ? "connected" : "offline", status_,
                        name(selection_.current()), firmwareVersion,
                        static_cast<unsigned long>(uxTaskGetStackHighWaterMark(nullptr)),
                        static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)),
                        static_cast<unsigned long>(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)));
          clearInput();
          continue;
        }
        if (!inputOverflow_ && std::strcmp(inputLine_, "RENDER_STATUS") == 0) {
          platform_.serial().printf("TAB5 RENDER redraw_count=%lu redraw_last_us=%lu redraw_max_us=%lu redraw_total_us=%llu "
                "clock_count=%lu clock_total_us=%llu chart_count=%lu chart_total_us=%llu chart_hits=%lu chart_misses=%lu "
                "chart_bytes=%lu glyph_hits=%lu glyph_misses=%lu mask_hits=%lu mask_misses=%lu transfer_count=%llu transfer_pixels=%llu transfer_total_us=%llu "
                "internal_free=%lu internal_min=%lu psram_free=%lu psram_min=%lu\n",
                static_cast<unsigned long>(redrawTiming_.count), static_cast<unsigned long>(redrawTiming_.last),
                static_cast<unsigned long>(redrawTiming_.maximum), static_cast<unsigned long long>(redrawTiming_.total),
                static_cast<unsigned long>(clockTiming_.count), static_cast<unsigned long long>(clockTiming_.total),
                static_cast<unsigned long>(chartTiming_.count), static_cast<unsigned long long>(chartTiming_.total),
                static_cast<unsigned long>(chartHits_), static_cast<unsigned long>(chartMisses_),
                static_cast<unsigned long>(chartLayer_.getBuffer() ? chartLayer_.width() * chartLayer_.height() * 2 : 0),
                static_cast<unsigned long>(smoothfont::glyphCache.hits()), static_cast<unsigned long>(smoothfont::glyphCache.misses()),
                static_cast<unsigned long>(smoothfont::maskCache.hits()), static_cast<unsigned long>(smoothfont::maskCache.misses()),
                static_cast<unsigned long long>(platform_.renderTransferCount()), static_cast<unsigned long long>(platform_.renderTransferPixels()),
                static_cast<unsigned long long>(platform_.renderTransferMicros()),
                static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)),
                static_cast<unsigned long>(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)),
                static_cast<unsigned long>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)),
                static_cast<unsigned long>(heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM)));
          clearInput();
          continue;
        }
        if (!inputOverflow_ && std::strcmp(inputLine_, "TRAFFIC_STATUS") == 0) {
          const auto& snapshot = trafficData().common;
          const char* result = !snapshot.valid ? "not_loaded" :
            snapshot.status == tab5::TrafficStatus::Ok ? "ok" :
            snapshot.status == tab5::TrafficStatus::Partial ? "partial" :
            snapshot.status == tab5::TrafficStatus::Disabled ? "disabled" : "unavailable";
          const uint32_t next = trafficIncidentNextFetchAt_;
          const uint32_t expiry = trafficIncidentExpiresAt_;
          platform_.serial().printf("TAB5 TRAFFIC visible=%u page=%s status=%s loading=%u next_s=%lu display_s=%lu\n",
            unsigned(trafficMode_ && !diagnostic_), trafficPage_ == TrafficPage::Overview ? "overview" : trafficPage_ == TrafficPage::Roads ? "highways" : "incidents", result,
            unsigned(loadingMarker() != LoadingMarker::None),
            static_cast<unsigned long>(next && static_cast<int32_t>(next - now) > 0 ? (next - now) / 1000u : 0),
            static_cast<unsigned long>(expiry && static_cast<int32_t>(expiry - now) > 0 ? (expiry - now) / 1000u : 0));
          clearInput();
          continue;
        }
        if (!inputOverflow_ && std::strcmp(inputLine_, "INPUT_STATUS") == 0) {
          unsigned supported = 0;
          for (unsigned index = 0; index < wifiSettings_.count; ++index)
            supported += wifiSettings_.networks[index].supported;
          const auto keyboard = platform_.keyboardStatus();
          const bool keyboardReady = keyboard.ready;
          const int keyMode = keyboard.mode, ledMode = keyboard.ledMode, pendingKeys = keyboard.pending;
          platform_.serial().printf("TAB5 INPUT touch=%u presses=%lu keyboard=%u events=%lu page=%u ssids=%u supported=%u "
                        "x=%d y=%d rawx=%d rawy=%d keymode=%d ledmode=%d pending=%d\n",
                        unsigned(platform_.touchEnabled()), static_cast<unsigned long>(touchPresses_),
                        unsigned(keyboardReady), static_cast<unsigned long>(keyboardEvents_),
                        unsigned(wifiSettings_.page), wifiSettings_.count, supported,
                        listTouchX_, listTouchY_, listRawX_, listRawY_, keyMode, ledMode, pendingKeys);
          clearInput();
          continue;
        }
        if (!inputOverflow_ && std::strcmp(inputLine_, "BATTERY_STATUS") == 0) {
          const auto power = platform_.battery();
          platform_.serial().printf("TAB5 BATTERY percent=%d charging=%u\n", power.percent, unsigned(power.charging));
          clearInput();
          continue;
        }
        bool clear = std::strncmp(inputLine_, "CLEAR ", 6) == 0;
        bool valid = clear ? acceptClear(now) : acceptSet(now);
        if (!valid)
          serialReply(inputOverflow_ ? "FORMAT" : clear ? "DENIED" : "INVALID");
        clearInput();
        continue;
      }
      if (c == 0) {
        inputOverflow_ = true;
        continue;
      }
      if (inputLength_ + 1 >= sizeof(inputLine_)) {
        inputOverflow_ = true;
        continue;
      }
      if (!inputOverflow_)
        inputLine_[inputLength_++] = char(c);
    }
  }
  static NetworkMessage* allocateNetworkMessage(const NetworkMessage* copy = nullptr) {
    void* storage = heap_caps_malloc(sizeof(NetworkMessage), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!storage) return nullptr;
    return copy ? new (storage) NetworkMessage(*copy) : new (storage) NetworkMessage{};
  }
  static void freeNetworkMessage(NetworkMessage* message) {
    if (!message) return;
    message->~NetworkMessage();
    heap_caps_free(message);
  }
  static void report(const NetworkMessage& message, const char* state, QueueHandle_t queue) {
    if (!queue)
      return;
    NetworkMessage* next = allocateNetworkMessage(&message);
    if (!next)
      return;
    strlcpy(next->status, state, sizeof(next->status));
    NetworkMessage* previous = nullptr;
    if (xQueueReceive(queue, &previous, 0) == pdTRUE) {
      if (previous) {
        const bool hasNewFavoriteResult = next->hasFavorites || next->hasFavoriteQuote ||
                                          next->hasFavoriteSummary || next->favoriteRequestResult ||
                                          next->hasWeather || next->weatherFailed || next->hasJmaOverview ||
                                          next->jmaOverviewFailed || next->jmaChartReady || next->jmaChartFailed ||
                                          next->hasTrafficIncidents || next->trafficUnauthorized || next->trafficRetryAfter;
        const bool hasPreviousFavoriteResult = previous->hasFavorites || previous->hasFavoriteQuote ||
                                               previous->hasFavoriteSummary || previous->favoriteRequestResult ||
                                               previous->hasWeather || previous->weatherFailed || previous->hasJmaOverview ||
                                               previous->jmaOverviewFailed || previous->jmaChartReady || previous->jmaChartFailed ||
                                               previous->hasTrafficIncidents || previous->trafficUnauthorized || previous->trafficRetryAfter;
        if (!hasNewFavoriteResult && hasPreviousFavoriteResult &&
            next->configGeneration == previous->configGeneration) {
          next->hasFavorites = previous->hasFavorites;
          next->hasFavoriteSummary = previous->hasFavoriteSummary;
          next->favoriteSummary = previous->favoriteSummary;
          next->hasFavoriteQuote = previous->hasFavoriteQuote;
          next->favoriteQuote = previous->favoriteQuote;
          std::memcpy(next->favoriteName, previous->favoriteName, sizeof(next->favoriteName));
          next->favoriteResultType = previous->favoriteResultType;
          next->favorites = previous->favorites;
          next->favoriteRequestResult = previous->favoriteRequestResult;
          next->favoriteGeneration = previous->favoriteGeneration;
          next->hasWeather = previous->hasWeather;
          next->weatherFailed = previous->weatherFailed;
          next->weather = previous->weather;
          next->hasJmaOverview = previous->hasJmaOverview;
          next->jmaOverviewFailed = previous->jmaOverviewFailed;
          next->jmaOverview = previous->jmaOverview;
          next->jmaChartReady = previous->jmaChartReady;
          next->jmaChartFailed = previous->jmaChartFailed;
          next->jmaChartLength = previous->jmaChartLength;
          std::memcpy(next->jmaChartObservedAt, previous->jmaChartObservedAt,
                      sizeof(next->jmaChartObservedAt));
          next->hasTrafficIncidents = previous->hasTrafficIncidents;
          next->trafficUnauthorized = previous->trafficUnauthorized;
          next->trafficRateLimited = previous->trafficRateLimited;
          next->trafficRetryAfter = previous->trafficRetryAfter;
          next->trafficGeneration = previous->trafficGeneration;
          next->trafficIncidents = previous->trafficIncidents;
        }
        if (!next->hasBoard && previous->hasBoard) {
          next->hasBoard = true;
          next->board = previous->board;
        }
      }
      freeNetworkMessage(previous);
    }
    if (xQueueSend(queue, &next, 0) != pdTRUE)
      freeNetworkMessage(next);
  }
  static void networkTaskEntry(void* context) { static_cast<App*>(context)->networkLoop(); }
  static void restartForNetwork() {
    networkRestartMarker = networkRestartSignature;
    esp_restart();
  }
  void watchNetworkOperation() {
    const uint32_t now = millis();
    watchedNetworkOperation_ = now ? now : UINT32_MAX;
  }
  static uint32_t nextPollSeconds(const tab5::Board& board, int64_t now) {
    if (board.replay)
      return board.pollSeconds;
    const int64_t jstMidnight = 86400 - (now + 9 * 3600) % 86400;
    int64_t wait = std::min<int64_t>(board.pollSeconds, jstMidnight + 1);
    for (const auto* market : {&board.jp, &board.us}) {
      if (market->nextAt > now)
        wait = std::min(wait, market->nextAt - now + 1);
    }
    return static_cast<uint32_t>(std::max<int64_t>(5, wait));
  }

  void appendFavoriteCharacter(char value) {
    const size_t used = std::strlen(favoriteQuery_);
    if (used + 1 < sizeof(favoriteQuery_)) {
      favoriteQuery_[used] = value;
      favoriteQuery_[used + 1] = 0;
    }
  }

  void searchFavoriteTickers() {
    if (!favoriteQuery_[0]) return;
    favoritePage_ = FavoritePage::Results;
    requestFavoriteWork(FavoriteWork::Search);
    redraw();
  }

  void favoriteKeyboardAction(uint8_t key, uint32_t modifier) {
    if (favoritePage_ == FavoritePage::Search) {
      if (key == 0x28) {
        searchFavoriteTickers();
        return;
      }
      if (key == 0x29) {
        favoritePage_ = FavoritePage::List;
        redraw();
        return;
      }
      if (key == 0x2a) {
        const size_t used = std::strlen(favoriteQuery_);
        if (used) favoriteQuery_[used - 1] = 0;
        redraw();
        return;
      }
      char value = 0;
      if (key >= 0x04 && key <= 0x1d)
        value = char((modifier ? 'A' : 'a') + key - 0x04);
      else if (key >= 0x1e && key <= 0x26)
        value = char('1' + key - 0x1e);
      else if (key == 0x27)
        value = '0';
      else if (key == 0x2c)
        value = ' ';
      else if (key == 0x2d)
        value = modifier ? '_' : '-';
      else if (key == 0x37)
        value = '.';
      if (value) {
        appendFavoriteCharacter(value);
        redraw();
      }
      return;
    }
    if ((favoritePage_ == FavoritePage::List || favoritePage_ == FavoritePage::Results) &&
        (key == 0x4f || key == 0x50)) {
      auto& page = favoritePage_ == FavoritePage::Results ? tickerResultsPage_ : favoriteListPage_;
      const auto& data = favoritePage_ == FavoritePage::Results ? tickerResults_ : favorites_;
        const uint8_t perPage = screen_.favoriteRows(favoritePage_ == FavoritePage::Results);
        const uint8_t pages = std::max<uint8_t>(1, (data.count + perPage - 1) / perPage);
      if (key == 0x4f && page + 1 < pages) ++page;
      if (key == 0x50 && page > 0) --page;
      redraw();
      return;
    }
    if (favoritePage_ == FavoritePage::Detail && key == 0x29) {
      favoriteViewing_ = false;
      favoritePage_ = favoriteDetailFromBoard_ ? FavoritePage::Closed : FavoritePage::List;
      favoriteViewingRequested_ = false;
      favoriteDetailFromBoard_ = false;
      redraw();
      return;
    }
    if (favoritePage_ == FavoritePage::Detail && favoriteDetailFromBoard_ &&
        (key == 0x4f || key == 0x50)) {
      const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
      const int pages = marketPages + (favorites_.count ? (favorites_.count + 4) / 5 : 0);
      if (key == 0x4f && page_ + 1 < pages) ++page_;
      if (key == 0x50 && page_ > 0) --page_;
      redraw();
    }
  }

  void handleFavoritesTap(int x, int y) {
    if (favoritePage_ == FavoritePage::Search) {
      if (y >= 246 && y < 510) {
        static const char* keys[] = {"1234567890", "QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM.-_"};
        const int row = (y - 246) / 66;
        const int count = std::strlen(keys[row]);
        const int left = (1280 - count * 76) / 2;
        const int column = (x - left) / 76;
        if (x >= left && column >= 0 && column < count &&
            (x - left) % 76 < 68 && (y - 246) % 66 < 56) {
          appendFavoriteCharacter(keys[row][column]);
          redraw();
          return;
        }
      }
      if (tab5::Rect{940,158,286,64}.has(x,y))
        searchFavoriteTickers();
      else if (screen_.bottomAligned({940,560,132,56}).has(x,y)) {
        favoriteQuery_[0] = 0;
        redraw();
      } else if (screen_.bottomAligned({1080,560,146,56}).has(x,y)) {
        favoritePage_ = FavoritePage::List;
        redraw();
      } else if (tab5::Rect{400,510,480,40}.has(x,y)) {
        appendFavoriteCharacter(' ');
        redraw();
      } else if (tab5::Rect{900,510,100,40}.has(x,y)) {
        const size_t used = std::strlen(favoriteQuery_);
        if (used) favoriteQuery_[used - 1] = 0;
        redraw();
      }
      return;
    }
    if (favoritePage_ == FavoritePage::Detail) {
      const auto target = tab5::hit(x,y, screen_);
      if (favoriteDetailFromBoard_ && target.hit == tab5::Hit::Row) {
        const auto rows = tab5::visibleRows(selection_.current(), board_.extraUS);
        const int marketPages = std::max(1, rows.pageCount());
        if (page_ >= marketPages) {
          const int index = (page_ - marketPages) * 5 + target.index;
          if (index >= 0 && index < favorites_.count) {
            const auto& item = favorites_.items[index];
            copyUtf8(favoriteName_, sizeof(favoriteName_), item.name);
            copyUtf8(favoriteTicker_, sizeof(favoriteTicker_), item.ticker);
            favoriteQuote_ = tab5::Quote{};
            favoriteQuoteLoading_ = true;
            favoriteQuoteFailed_ = false;
            favoriteViewing_ = true;
            favoritePage_ = FavoritePage::Detail;
            requestFavoriteWork(FavoriteWork::Quote, item.ticker);
          }
        } else {
          tab5::Symbol symbol;
          if (rows.at(page_, target.index, symbol)) {
            favoritePage_ = FavoritePage::Closed;
            favoriteViewing_ = false;
            favoriteViewingRequested_ = false;
            favoriteDetailFromBoard_ = false;
            selection_.choose(symbol, millis());
            page_ = 0;
          }
        }
        redraw();
        return;
      }
      switch (target.hit) {
        case tab5::Hit::Auto:
          favoritePage_ = favoriteDetailFromBoard_ ? FavoritePage::Closed : FavoritePage::List;
          favoriteViewing_ = false;
          favoriteViewingRequested_ = false;
          favoriteDetailFromBoard_ = false;
          break;
        case tab5::Hit::Pin:
          if (!favoriteDetailFromBoard_)
            requestFavoriteWork(FavoriteWork::Remove, favoriteTicker_);
          break;
        case tab5::Hit::D5: period_ = 5; break;
        case tab5::Hit::D20: period_ = 20; break;
        case tab5::Hit::D60: period_ = 60; break;
        case tab5::Hit::Refresh:
          favoriteQuoteLoading_ = true;
          favoriteQuoteFailed_ = false;
          requestFavoriteWork(FavoriteWork::Quote, favoriteTicker_);
          break;
        case tab5::Hit::Page:
          if (favoriteDetailFromBoard_) {
            const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
            const int totalPages = marketPages + (favorites_.count ? (favorites_.count + 4) / 5 : 0);
            if (totalPages > 1) page_ = (page_ + 1) % totalPages;
          } else {
            favoritePage_ = FavoritePage::List;
            favoriteViewing_ = false;
            favoriteViewingRequested_ = false;
          }
          break;
        case tab5::Hit::Favorites:
          if (favoriteDetailFromBoard_) {
            favoritePage_ = FavoritePage::Closed;
            favoriteViewing_ = false;
            favoriteViewingRequested_ = false;
            favoriteDetailFromBoard_ = false;
          } else {
            requestFavoriteWork(FavoriteWork::Remove, favoriteTicker_);
          }
          break;
        case tab5::Hit::Diagnostic: diagnostic_ = true; break;
        default: break;
      }
      redraw();
      return;
    }
    if (screen_.bottomAligned({40,560,208,64}).has(x,y)) {
      favoritePage_ = FavoritePage::Search;
      favoriteQuery_[0] = 0;
      redraw();
    } else if (screen_.bottomAligned({1040,560,216,64}).has(x,y)) {
      favoritePage_ = FavoritePage::Closed;
      redraw();
    } else if ((favoritePage_ == FavoritePage::Results || favoritePage_ == FavoritePage::List) &&
               (screen_.bottomAligned({264,560,108,64}).has(x,y) || screen_.bottomAligned({384,560,108,64}).has(x,y))) {
      auto& page = favoritePage_ == FavoritePage::Results ? tickerResultsPage_ : favoriteListPage_;
      const auto& data = favoritePage_ == FavoritePage::Results ? tickerResults_ : favorites_;
      const uint8_t perPage = screen_.favoriteRows(favoritePage_ == FavoritePage::Results);
      const uint8_t pages = std::max<uint8_t>(1, (data.count + perPage - 1) / perPage);
      if (pages > 1) {
        if (x < 372 && page > 0) --page;
        if (x >= 384 && page + 1 < pages) ++page;
      }
      redraw();
    } else if (y >= 150 && y < 534 + screen_.height - 720) {
      const int rowHeight = favoritePage_ == FavoritePage::Results ? 48 : 64;
      const int perPage = screen_.favoriteRows(favoritePage_ == FavoritePage::Results);
      const int row = (y - 150) / rowHeight;
      const auto& items = favoritePage_ == FavoritePage::Results ? tickerResults_ : favorites_;
      const int index = int(favoritePage_ == FavoritePage::Results ? tickerResultsPage_ : favoriteListPage_) * perPage + row;
      if (row >= 0 && row < perPage && index < items.count &&
          screen_.favoriteRow(row, favoritePage_ == FavoritePage::Results).has(x, y)) {
        const auto& item = items.items[index];
        if (favoritePage_ == FavoritePage::Results) {
          if (tab5::Rect{1060,static_cast<int16_t>(151 + row * rowHeight),150,40}.has(x,y)) {
            requestFavoriteWork(FavoriteWork::Add, item.ticker);
          }
        } else {
          favoriteIndex_ = static_cast<uint8_t>(index);
          copyUtf8(favoriteTicker_, sizeof(favoriteTicker_), item.ticker);
          copyUtf8(favoriteName_, sizeof(favoriteName_), item.name);
          favoriteQuote_ = tab5::Quote{};
          favoriteQuoteLoading_ = true;
          favoriteQuoteFailed_ = false;
          favoriteViewing_ = true;
          favoriteDetailFromBoard_ = false;
          favoritePage_ = FavoritePage::Detail;
          requestFavoriteWork(FavoriteWork::Quote, item.ticker);
        }
        redraw();
      }
    }
  }

  void requestRefresh(uint32_t now) {
    if (rateLimitUntil_ && static_cast<int32_t>(now - rateLimitUntil_) < 0)
      return;
    if (lastManualRefresh_ && now - lastManualRefresh_ < 10000)
      return;
    lastManualRefresh_ = now;
    if (favoriteViewing_) {
      favoriteQuoteLoading_ = true;
      favoriteQuoteFailed_ = false;
      requestFavoriteWork(FavoriteWork::Quote, favoriteTicker_);
    }
    else refreshRequested_ = true;
  }

  void scanWifi() {
    scannedCount_ = 0;
    if (WiFi.status() != WL_CONNECTED)
      WiFi.disconnect(false, false);
    const int16_t results = WiFi.scanNetworks(false, false, false, 160);
    // Arduino WiFi addresses individual scan results with an 8-bit index.
    for (int i = 0; i < results && i <= UINT8_MAX; ++i) {
      const String name = WiFi.SSID(i);
      if (!name.length() || name.length() > 32)
        continue;
      WifiAccessPoint found{};
      strlcpy(found.ssid, name.c_str(), sizeof(found.ssid));
      found.rssi = WiFi.RSSI(i);
      const auto security = WiFi.encryptionType(i);
      found.supported = security == WIFI_AUTH_WPA2_PSK || security == WIFI_AUTH_WPA_WPA2_PSK ||
                        security == WIFI_AUTH_WPA3_PSK || security == WIFI_AUTH_WPA2_WPA3_PSK;
      auto* end = scannedNetworks_ + scannedCount_;
      auto* duplicate = std::find_if(scannedNetworks_, end, [&](const WifiAccessPoint& entry) {
        return strcmp(entry.ssid, found.ssid) == 0;
      });
      const auto better = [](const WifiAccessPoint& left, const WifiAccessPoint& right) {
        return left.supported != right.supported ? left.supported : left.rssi > right.rssi;
      };
      if (duplicate != end) {
        if (better(found, *duplicate))
          *duplicate = found;
      } else if (scannedCount_ < WifiSettings::MaxNetworks) {
        *end = found;
        ++scannedCount_;
      } else {
        auto* weakest = std::max_element(scannedNetworks_, end, better);
        if (better(found, *weakest))
          *weakest = found;
      }
    }
    WiFi.scanDelete();
    std::sort(scannedNetworks_, scannedNetworks_ + scannedCount_, [](const WifiAccessPoint& a, const WifiAccessPoint& b) {
      return a.rssi == b.rssi ? strcmp(a.ssid, b.ssid) < 0 : a.rssi > b.rssi;
    });
    wifiWork_ = results >= 0 ? WifiWork::ScanReady : WifiWork::ScanFailed;
  }

  void joinWifi() {
    WiFi.disconnect(false, false, 1000);
    if (WiFi.status() == WL_CONNECTED) {
      wifiWork_ = WifiWork::JoinFailed;
      return;
    }
    WiFi.begin(pendingNetwork_.ssid, pendingNetwork_.password);
    const uint32_t started = millis();
    while (millis() - started < 15000) {
      if (WiFi.status() == WL_CONNECTED && WiFi.SSID() == pendingNetwork_.ssid) {
        wifiWork_ = WifiWork::Joined;
        return;
      }
      vTaskDelay(pdMS_TO_TICKS(100));
    }
    WiFi.disconnect(false, false);
    wifiWork_ = WifiWork::JoinFailed;
  }

  void waitForWifiWork(uint32_t ms) {
    const uint32_t started = millis();
    while (wifiWork_ == WifiWork::Idle && millis() - started < ms)
      vTaskDelay(pdMS_TO_TICKS(100));
  }

  void requestFavoriteWork(FavoriteWork work, const char* tickerValue = nullptr) {
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    if (tickerValue)
      strlcpy(favoriteRequestTicker_, tickerValue, sizeof(favoriteRequestTicker_));
    if (work == FavoriteWork::Search)
      strlcpy(favoriteRequestQuery_, favoriteQuery_, sizeof(favoriteRequestQuery_));
    favoriteRequestGeneration_.fetch_add(1);
    favoriteWorkRequested_ = work;
    if (configMutex_)
      xSemaphoreGive(configMutex_);
    favoriteWork_ = work;
    if (work == FavoriteWork::Quote)
      favoriteViewingRequested_ = true;
    refreshRequested_ = true;
  }

  void requestWeatherWork() {
    favoriteRequestGeneration_.fetch_add(1);
    favoriteWork_ = FavoriteWork::Weather;
    favoriteWorkRequested_ = FavoriteWork::Weather;
    refreshRequested_ = true;
  }

  void requestJmaWork(FavoriteWork work) {
    favoriteRequestGeneration_.fetch_add(1);
    favoriteWork_ = work;
    favoriteWorkRequested_ = work;
    refreshRequested_ = true;
    if (work == FavoriteWork::JmaOverview) {
      jmaOverviewLoaded_ = false;
      jmaOverviewFailed_ = false;
    }
    if (work == FavoriteWork::JmaChart) {
      jmaChartFailed_ = false;
    }
  }

  void performFavoriteWork(const DeviceConfig& config, NetworkMessage& message,
                           uint8_t* response, uint32_t generation, bool replay,
                           uint32_t& doNotSendBefore) {
    FavoriteWork work = FavoriteWork::None;
    char tickerValue[33]{};
    char query[24]{};
    uint32_t favoriteGeneration = 0;
    if (configMutex_)
      xSemaphoreTake(configMutex_, portMAX_DELAY);
    work = favoriteWorkRequested_.exchange(FavoriteWork::None);
    if (work == FavoriteWork::None) {
      if (configMutex_)
        xSemaphoreGive(configMutex_);
      return;
    }
    favoriteFetchInFlight_ = work;
    strlcpy(tickerValue, favoriteRequestTicker_, sizeof(tickerValue));
    strlcpy(query, favoriteRequestQuery_, sizeof(query));
    favoriteGeneration = favoriteRequestGeneration_.load();
    if (configMutex_)
      xSemaphoreGive(configMutex_);

    char path[128]{};
    esp_http_client_method_t method = HTTP_METHOD_GET;
    switch (work) {
      case FavoriteWork::List:
        strlcpy(path, "/v1/favorites", sizeof(path));
        break;
      case FavoriteWork::BackgroundSummary:
        strlcpy(path, "/v1/favorites/summary", sizeof(path));
        break;
      case FavoriteWork::Weather:
        strlcpy(path, "/v1/weather/detailed", sizeof(path));
        break;
      case FavoriteWork::JmaOverview:
        strlcpy(path, "/v1/weather/jma", sizeof(path));
        break;
      case FavoriteWork::JmaChart:
        strlcpy(path, "/v1/weather/jma/chart", sizeof(path));
        break;
      case FavoriteWork::TrafficIncidents:
        strlcpy(path, "/v1/traffic/nearby/full", sizeof(path));
        break;
      case FavoriteWork::Search: {
        size_t at = strlcpy(path, "/v1/tickers?q=", sizeof(path));
        for (const char* c = query; *c && at + 4 < sizeof(path); ++c) {
          const unsigned char ch = static_cast<unsigned char>(*c);
          if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
              (ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '^' || ch == '_')
            path[at++] = char(ch);
          else {
            snprintf(path + at, sizeof(path) - at, "%%%02X", ch);
            at += 3;
          }
        }
        break;
      }
      case FavoriteWork::Add:
        snprintf(path, sizeof(path), "/v1/favorites/%s", tickerValue);
        method = HTTP_METHOD_PUT;
        break;
      case FavoriteWork::Remove:
        snprintf(path, sizeof(path), "/v1/favorites/%s", tickerValue);
        method = HTTP_METHOD_DELETE;
        break;
      case FavoriteWork::Quote:
        snprintf(path, sizeof(path), "/v1/favorites/%s", tickerValue);
        break;
      default:
        return;
    }
    char chartObservedAt[21]{};
    const uint8_t chartStagingSlot = 1 - jmaChartPublishedSlot_.load(std::memory_order_acquire);
    const bool trafficWork = work == FavoriteWork::TrafficIncidents;
    if (trafficWork && (!trafficVisibleRequested_.load() || favoriteGeneration != favoriteRequestGeneration_.load())) {
      favoriteFetchInFlight_ = FavoriteWork::None;
      return;
    }
    std::unique_ptr<uint8_t, decltype(&heap_caps_free)> trafficBuffer(nullptr, &heap_caps_free);
    FetchResult result;
    if (trafficWork) {
      trafficBuffer.reset(static_cast<uint8_t*>(heap_caps_malloc(transport::maxTrafficBodyBytes,
                                                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
      if (trafficBuffer)
        result = fetchApi(config, path, method, trafficBuffer.get(), transport::maxTrafficBodyBytes,
                          35000, transport::ContentMode::TrafficJson);
    } else if (work == FavoriteWork::JmaChart) {
      result = fetchApi(config, path, method, jmaChartBuffers_[chartStagingSlot], 262144, 18000,
                        transport::ContentMode::Png, chartObservedAt);
    } else {
      result = fetchApi(config, path, method, response, 32768,
                        work == FavoriteWork::Weather || work == FavoriteWork::JmaOverview ? 18000 : 5000);
    }
    if (work == FavoriteWork::Weather && result.error == FetchError::None && result.status == 404)
      result = fetchApi(config, "/v1/weather", HTTP_METHOD_GET, response, 32768, 18000);
    message.configGeneration = generation;
    message.favoriteGeneration = favoriteGeneration;
    message.hasFavorites = false;
    message.hasFavoriteSummary = false;
    message.hasFavoriteQuote = false;
    message.hasWeather = false;
    message.weatherFailed = false;
    message.hasJmaOverview = false;
    message.jmaOverviewFailed = false;
    message.jmaChartReady = false;
    message.jmaChartFailed = false;
    message.jmaChartLength = 0;
    message.jmaChartObservedAt[0] = 0;
    message.retryAfter = 0;
    message.favoriteResultType = static_cast<uint8_t>(work);
    message.favoriteRequestResult = true;
    if (work == FavoriteWork::BackgroundSummary && result.error == FetchError::None &&
        result.status == 404) {
      // Older Workers do not have the summary route yet. Keep their list usable,
      // and clear summary values so stale prices from another response are not shown.
      result = fetchApi(config, "/v1/favorites", HTTP_METHOD_GET, response, 32768);
      if (result.error == FetchError::None && result.status == 200) {
        const char* json = reinterpret_cast<const char*>(response);
        const bool valid = parseFavorites(json, result.length, message.favorites);
        message.hasFavorites = valid;
        message.hasFavoriteSummary = valid;
        message.favoriteSummary = FavoriteSummaryData{};
        message.configGeneration = generation;
        message.favoriteGeneration = favoriteGeneration;
        message.favoriteResultType = static_cast<uint8_t>(work);
        message.favoriteRequestResult = valid;
        report(message, valid ? "ONLINE" : "BAD FAVORITES", networkQueue_);
        message.hasFavorites = false;
        message.hasFavoriteSummary = false;
        message.favoriteRequestResult = false;
        return;
      }
    }
    if (result.error != FetchError::None || result.status != 200) {
      if (work == FavoriteWork::TrafficIncidents) {
        message.trafficGeneration = favoriteGeneration;
        message.trafficUnauthorized = result.status == 401 || result.status == 403;
        message.favoriteRequestResult = true;
      }
      if (result.status == 429 && trafficWork) {
        message.trafficRateLimited = true;
        const uint32_t fallback = 1800;
        message.trafficRetryAfter = result.retryAfter > 0 && result.retryAfter <= 86400 ? result.retryAfter : fallback;
      } else if (result.status == 429) {
        message.retryAfter = result.retryAfter > 0 && result.retryAfter <= 900
                                 ? result.retryAfter : 900;
        doNotSendBefore = millis() + message.retryAfter * 1000u;
      }
      if (trafficWork && result.status != 401 && result.status != 403 && !message.trafficRetryAfter)
        message.trafficRetryAfter = 1800;
      strlcpy(message.status, result.status == 404 ? "TICKER NOT FOUND" :
              result.status == 429 ? "RATE LIMITED" : "FAVORITES ERROR", sizeof(message.status));
      if (work == FavoriteWork::Weather || work == FavoriteWork::JmaOverview || work == FavoriteWork::JmaChart) {
        message.weatherFailed = true;
        message.jmaOverviewFailed = work == FavoriteWork::JmaOverview;
        message.jmaChartFailed = work == FavoriteWork::JmaChart;
        message.favoriteRequestResult = true;
        strlcpy(message.status, result.status == 429 ? "WEATHER RATE LIMITED" : "WEATHER ERROR",
                sizeof(message.status));
        report(message, message.status, networkQueue_);
        message.weatherFailed = false;
        message.favoriteRequestResult = false;
        return;
      }
      report(message, message.status, networkQueue_);
      message.favoriteRequestResult = false;
      return;
    }
    const char* json = reinterpret_cast<const char*>(trafficWork ? trafficBuffer.get() : response);
    bool valid = false;
    if (work == FavoriteWork::Weather) {
      valid = parseWeather(json, result.length, message.weather);
      message.hasWeather = valid;
      message.weatherFailed = !valid;
      message.favoriteRequestResult = true;
      if (!valid) strlcpy(message.status, "WEATHER BAD RESPONSE", sizeof(message.status));
    } else if (work == FavoriteWork::JmaOverview) {
      valid = parseJmaOverview(json, result.length, message.jmaOverview);
      message.hasJmaOverview = valid;
      message.jmaOverviewFailed = !valid;
      message.favoriteRequestResult = true;
      if (!valid) strlcpy(message.status, "JMA OVERVIEW BAD RESPONSE", sizeof(message.status));
    } else if (work == FavoriteWork::JmaChart) {
      const uint8_t* chartBytes = jmaChartBuffers_[chartStagingSlot];
      valid = result.length >= 24 && result.length <= 262144 && chartBytes &&
              chartBytes[0] == 0x89 && chartBytes[1] == 'P' &&
              chartBytes[2] == 'N' && chartBytes[3] == 'G' && chartObservedAt[0] &&
              chartBytes[12] == 'I' && chartBytes[13] == 'H' && chartBytes[14] == 'D' && chartBytes[15] == 'R';
      if (valid) {
        const uint32_t imageWidth = (uint32_t(chartBytes[16]) << 24) | (uint32_t(chartBytes[17]) << 16) |
                                    (uint32_t(chartBytes[18]) << 8) | chartBytes[19];
        const uint32_t imageHeight = (uint32_t(chartBytes[20]) << 24) | (uint32_t(chartBytes[21]) << 16) |
                                     (uint32_t(chartBytes[22]) << 8) | chartBytes[23];
        valid = imageWidth > 0 && imageWidth <= 2048 && imageHeight > 0 && imageHeight <= 2048;
      }
      message.jmaChartReady = valid;
      message.jmaChartFailed = !valid;
      message.jmaChartLength = valid ? static_cast<uint32_t>(result.length) : 0;
      message.jmaChartObservedAt[0] = 0;
      if (valid) {
        message.jmaChartObservedAt[0] = chartObservedAt[0];
        strlcpy(message.jmaChartObservedAt, chartObservedAt, sizeof(message.jmaChartObservedAt));
      }
      message.favoriteRequestResult = true;
      if (!valid) strlcpy(message.status, "JMA CHART BAD RESPONSE", sizeof(message.status));
    } else if (trafficWork) {
      std::shared_ptr<tab5::TrafficFullSnapshot> decoded(new (std::nothrow) tab5::TrafficFullSnapshot{});
      valid = decoded && tab5::decodeTrafficFull(json, result.length, *decoded);
      if (valid) message.trafficIncidents = std::move(decoded);
      message.hasTrafficIncidents = valid;
      message.trafficGeneration = favoriteGeneration;
      message.favoriteRequestResult = true;
    } else if (work == FavoriteWork::BackgroundSummary) {
      valid = parseFavoriteSummary(json, result.length, message.favoriteSummary, message.favorites);
      message.hasFavoriteSummary = valid;
      message.hasFavorites = valid;
    } else if (work == FavoriteWork::List || work == FavoriteWork::Search ||
        work == FavoriteWork::Add || work == FavoriteWork::Remove) {
      valid = parseFavorites(json, result.length, message.favorites);
      message.hasFavorites = valid;
    } else {
      time_t now = 0;
      time(&now);
      valid = parseFavoriteQuote(json, result.length, tickerValue, replay, now,
                                 message.favoriteName, sizeof(message.favoriteName),
                                 message.favoriteQuote);
      message.hasFavoriteQuote = valid;
    }
    if (trafficWork && !valid && result.status == 200 && !message.trafficRetryAfter)
      message.trafficRetryAfter = 1800;
    if (trafficWork && !valid) strlcpy(message.status, "TRAFFIC BAD RESPONSE", sizeof(message.status));
    report(message, valid ? (work == FavoriteWork::Weather || work == FavoriteWork::JmaOverview || work == FavoriteWork::JmaChart ? "WEATHER ONLINE" : "ONLINE") :
                           (work == FavoriteWork::Weather || work == FavoriteWork::JmaOverview || work == FavoriteWork::JmaChart ? "WEATHER BAD RESPONSE" : "BAD FAVORITES"),
           networkQueue_);
    message.hasFavorites = false;
    message.hasFavoriteSummary = false;
    message.hasFavoriteQuote = false;
    message.hasWeather = false;
    message.weatherFailed = false;
    message.hasJmaOverview = false;
    message.jmaOverviewFailed = false;
    message.jmaChartReady = false;
    message.jmaChartFailed = false;
    message.jmaChartLength = 0;
    message.favoriteRequestResult = false;
  }

  void networkLoop() {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setScanTimeout(12000);
    unsigned wifiIndex = 0;
    uint32_t delaySeconds = 5;
    uint32_t observedGeneration = 0;
    uint32_t observedEndpointGeneration = 0;
    bool authPaused = false;
    uint32_t doNotSendBefore = 0;
    uint32_t lastRequestStarted = 0;
    uint32_t lastWeatherRequest = 0;
    bool replayMode = false;
    bool summaryPending = true;
    tab5::NetworkRecovery recovery;
    NetworkMessage* messageStorage = nullptr;
    while (!messageStorage) {
      messageStorage = allocateNetworkMessage();
      if (!messageStorage) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    NetworkMessage& message = *messageStorage;
    DeviceConfig deviceConfig{};
    uint8_t* response =
        static_cast<uint8_t*>(heap_caps_malloc(32768, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!response) {
      report(message, "NO PSRAM", networkQueue_);
      freeNetworkMessage(messageStorage);
      vTaskDelete(nullptr);
      return;
    }
    for (;;) {
      const auto work = wifiWork_.load();
      if (work != WifiWork::Idle) {
        if (work == WifiWork::ScanRequested)
          scanWifi();
        else if (work == WifiWork::JoinRequested) {
          wifiIndex = 0;
          joinWifi();
        } else if (work == WifiWork::Restore) {
          WiFi.disconnect(false, false);
          wifiIndex = 0;
          wifiWork_ = WifiWork::Idle;
        } else {
          vTaskDelay(pdMS_TO_TICKS(100));
        }
        continue;
      }
      uint32_t endpointGeneration;
      const uint32_t generation = copyConfig(deviceConfig, endpointGeneration);
      message.configGeneration = generation;
      message.retryAfter = 0;
      message.hasTrafficIncidents = false;
      message.trafficUnauthorized = false;
      message.trafficRateLimited = false;
      message.trafficRetryAfter = 0;
      message.trafficGeneration = 0;
      message.trafficIncidents.reset();
      if (generation != observedGeneration) {
        observedGeneration = generation;
        wifiIndex = 0;
        delaySeconds = 5;
        WiFi.disconnect(false, false);
      }
      if (endpointGeneration != observedEndpointGeneration) {
        observedEndpointGeneration = endpointGeneration;
        authPaused = false;
        doNotSendBefore = 0;
        recovery = {};
      }
      if (authPaused || deviceConfig.wifiCount == 0 ||
          (doNotSendBefore != 0 && static_cast<int32_t>(millis() - doNotSendBefore) < 0)) {
        vTaskDelay(pdMS_TO_TICKS(250));
        continue;
      }
      doNotSendBefore = 0;
      if (WiFi.status() != WL_CONNECTED) {
        recovery.otherResult();
        WiFi.disconnect(false, false);
        if (deviceConfig.wifiCount) {
          const auto& network = deviceConfig.wifi[wifiIndex % deviceConfig.wifiCount];
          WiFi.begin(network.ssid, network.password);
          wifiIndex++;
        }
        report(message, "JOINING", networkQueue_);
        uint32_t started = millis();
        while (WiFi.status() != WL_CONNECTED && millis() - started < 15000 && wifiWork_ == WifiWork::Idle) {
          vTaskDelay(pdMS_TO_TICKS(100));
        }
        if (wifiWork_ != WifiWork::Idle)
          continue;
        if (WiFi.status() != WL_CONNECTED) {
          report(message, "WIFI OFFLINE", networkQueue_);
          waitForWifiWork(delaySeconds * 1000);
          delaySeconds = std::min<uint32_t>(delaySeconds * 2, 300);
          continue;
        }
        delaySeconds = 5;
        configTzTime("JST-9", "pool.ntp.org", "time.google.com");
      }
      if (!timeSynchronized_) {
        report(message, "SYNCING NTP", networkQueue_);
        const uint32_t started = millis();
        while (!timeSynchronized_ && WiFi.status() == WL_CONNECTED &&
               millis() - started < 15000 && wifiWork_ == WifiWork::Idle) {
          vTaskDelay(pdMS_TO_TICKS(100));
        }
        if (wifiWork_ != WifiWork::Idle)
          continue;
        if (!timeSynchronized_) {
          report(message, "TIME NOT SYNCED", networkQueue_);
          waitForWifiWork(1000);
          continue;
        }
      }
      if (!deviceConfig.origin[0] || !deviceConfig.token[0]) {
        waitForWifiWork(1000);
        continue;
      }
      if (weatherVisibleRequested_.load() && favoriteWorkRequested_.load() == FavoriteWork::None) {
        const uint32_t elapsed = lastWeatherRequest ? millis() - lastWeatherRequest : 900000;
        if (elapsed >= 900000) {
          FavoriteWork expected = FavoriteWork::None;
          favoriteWorkRequested_.compare_exchange_strong(expected, FavoriteWork::Weather);
          continue;
        }
        const uint32_t waitStarted = millis();
        while (weatherVisibleRequested_.load() && favoriteWorkRequested_.load() == FavoriteWork::None &&
               wifiWork_ == WifiWork::Idle && millis() - waitStarted < 900000 - elapsed)
          vTaskDelay(pdMS_TO_TICKS(100));
        continue;
      }
      if (lastRequestStarted && millis() - lastRequestStarted < 5000) {
        vTaskDelay(pdMS_TO_TICKS(100));
        continue;
      }
      lastRequestStarted = millis();
      if (favoriteWorkRequested_.load() != FavoriteWork::None) {
        const FavoriteWork pending = favoriteWorkRequested_.load();
        if (pending == FavoriteWork::Weather) lastWeatherRequest = millis();
        performFavoriteWork(deviceConfig, message, response, generation, replayMode, doNotSendBefore);
        favoriteFetchInFlight_ = FavoriteWork::None;
        refreshRequested_ = false;
        if (summaryPending && !weatherVisibleRequested_.load()) {
          FavoriteWork expected = FavoriteWork::None;
          if (favoriteWorkRequested_.compare_exchange_strong(expected, FavoriteWork::BackgroundSummary))
            summaryPending = false;
        }
        continue;
      }
      if (recovery.canWatchOperation())
        watchNetworkOperation();
      boardFetchInFlight_ = true;
      FetchResult fetch = fetchBoard(deviceConfig, response, 32768);
      boardFetchInFlight_ = false;
      watchedNetworkOperation_ = 0;
      const bool linkFailure = fetch.error == FetchError::Network || fetch.error == FetchError::Timeout;
      if (!linkFailure || WiFi.status() != WL_CONNECTED) {
        recovery.otherResult();
      } else if (wifiWork_ == WifiWork::Idle && recovery.transportFailed()) {
        networkReconnects_.fetch_add(1);
        report(message, "WIFI RECONNECTING", networkQueue_);
        // A stale hosted Wi-Fi link can still report WL_CONNECTED. If its
        // disconnect also fails, restart the P4 to reinitialize the C6 link.
        watchNetworkOperation();
        const bool disconnected = WiFi.disconnect(false, false, 1000);
        watchedNetworkOperation_ = 0;
        if (disconnected || WiFi.status() != WL_CONNECTED)
          continue;
        if (wifiWork_ == WifiWork::Idle)
          restartForNetwork();
      }
      bool fetchOkay = false;
      bool forceRateWait = false;
      uint32_t waitSeconds = delaySeconds;
      if (fetch.error != FetchError::None) {
        const char* state = fetch.error == FetchError::TLS        ? "TLS ERROR"
                            : fetch.error == FetchError::Timeout  ? "TIMEOUT"
                            : fetch.error == FetchError::Protocol ? "BAD RESPONSE"
                                                                  : "NETWORK ERROR";
        report(message, state, networkQueue_);
        if (fetch.error == FetchError::TLS) {
          waitSeconds = 60;
          forceRateWait = true;
        }
      } else if (fetch.status == 401) {
        message.clearBoard = true;
        report(message, "KEY REJECTED", networkQueue_);
        message.clearBoard = false;
        authPaused = true;
        continue;
      } else if (fetch.status == 429) {
        message.retryAfter = fetch.retryAfter > 0 && fetch.retryAfter <= 900 ? fetch.retryAfter : 900;
        report(message, "RATE LIMITED", networkQueue_);
        waitSeconds = message.retryAfter;
        forceRateWait = true;
      } else if (fetch.status != 200)
        report(message, "API ERROR", networkQueue_);
      else if (tab5::decodeBoardInto(reinterpret_cast<const char*>(response), fetch.length,
                                     message.board)) {
        replayMode = message.board.replay;
        message.hasBoard = true;
        report(message, "ONLINE", networkQueue_);
        message.hasBoard = false;
        fetchOkay = true;
        recovery.boardReceived();
        delaySeconds = 5;
        summaryPending = true;
      } else
        report(message, "BAD JSON", networkQueue_);
      if (!fetchOkay && waitSeconds < 300)
        delaySeconds = std::min<uint32_t>(delaySeconds * 2, 300);
      if (forceRateWait) {
        doNotSendBefore = millis() + waitSeconds * 1000;
        refreshRequested_ = false;
        continue;
      }
      const uint32_t seconds = fetchOkay ? nextPollSeconds(message.board, time(nullptr)) : waitSeconds;
      for (uint32_t passed = 0;
           passed < seconds * 10 && WiFi.status() == WL_CONNECTED && !refreshRequested_.load() &&
           wifiWork_ == WifiWork::Idle && favoriteWorkRequested_.load() == FavoriteWork::None;
           ++passed) {
        vTaskDelay(pdMS_TO_TICKS(100));
      }
      refreshRequested_ = false;
      if (favoriteViewingRequested_) {
        FavoriteWork expected = FavoriteWork::None;
        if (favoriteWorkRequested_.compare_exchange_strong(expected, FavoriteWork::Quote))
          refreshRequested_ = true;
      }
      if (summaryPending) {
        FavoriteWork expected = FavoriteWork::None;
        if (favoriteWorkRequested_.compare_exchange_strong(expected, FavoriteWork::BackgroundSummary))
          summaryPending = false;
      }
    }
    heap_caps_free(response);
    freeNetworkMessage(messageStorage);
  }

  const WifiCredential* savedWifi(const char* ssid) const {
    for (uint8_t i = 0; i < config_.wifiCount; ++i) {
      if (strcmp(config_.wifi[i].ssid, ssid) == 0)
        return &config_.wifi[i];
    }
    return nullptr;
  }

  void requestWifiScan() {
    const auto work = wifiWork_.load();
    if (work != WifiWork::Idle) {
      wifiSettings_.scanning = work == WifiWork::ScanRequested || work == WifiWork::ScanReady ||
                               work == WifiWork::ScanFailed;
      return;
    }
    wifiSettings_.count = 0;
    wifiSettings_.scanning = true;
    wifiSettings_.notice = nullptr;
    wifiWork_ = WifiWork::ScanRequested;
  }

  void openWifiSettings() {
    usbWindow_ = false;
    nonce_[0] = 0;
    clearInput();
    wifiSettings_.open();
    requestWifiScan();
  }

  void submitWifi(bool useSaved) {
    if (wifiWork_ != WifiWork::Idle || wifiSettings_.selected >= wifiSettings_.count)
      return;
    const auto& accessPoint = wifiSettings_.networks[wifiSettings_.selected];
    if (!accessPoint.supported)
      return;
    strlcpy(pendingNetwork_.ssid, accessPoint.ssid, sizeof(pendingNetwork_.ssid));
    const auto* saved = useSaved ? savedWifi(accessPoint.ssid) : nullptr;
    strlcpy(pendingNetwork_.password, saved ? saved->password : wifiSettings_.password,
            sizeof(pendingNetwork_.password));
    if ((useSaved && !saved) || !ConfigStore::validWifiCredential(pendingNetwork_)) {
      wipeWifiCandidate();
      wifiSettings_.notice = "SSIDまたはパスワードが無効です（8〜63文字）";
      return;
    }
    wifiSettings_.clearPassword();
    wifiSettings_.notice = nullptr;
    wifiSettings_.page = WifiSettings::Page::Connecting;
    wifiWork_ = WifiWork::JoinRequested;
  }

  void wipeWifiCandidate() {
    volatile auto* bytes = reinterpret_cast<volatile uint8_t*>(&pendingNetwork_);
    for (size_t i = 0; i < sizeof(pendingNetwork_); ++i)
      bytes[i] = 0;
  }

  void serviceWifiSettings() {
    if (touchWasDown_)
      return;
    const auto work = wifiWork_.load();
    if (work == WifiWork::ScanReady || work == WifiWork::ScanFailed) {
      wifiSettings_.scanning = false;
      wifiSettings_.count = work == WifiWork::ScanReady ? scannedCount_ : 0;
      for (unsigned i = 0; i < wifiSettings_.count; ++i) {
        wifiSettings_.networks[i] = scannedNetworks_[i];
        wifiSettings_.networks[i].saved = savedWifi(scannedNetworks_[i].ssid) != nullptr;
      }
      wifiSettings_.notice = work == WifiWork::ScanFailed ? "スキャンに失敗しました" : nullptr;
      wifiWork_ = WifiWork::Idle;
    } else if (work == WifiWork::Joined || work == WifiWork::JoinFailed) {
      if (work == WifiWork::Joined) {
        DeviceConfig next = config_;
        const bool initial = !configured_;
        next.wifi[0] = pendingNetwork_;
        next.wifiCount = 1;
        bool saved;
        if (initial) {
          saved = configStore_.saveInitialWifi(pendingNetwork_);
        } else {
          for (uint8_t i = 0; i < config_.wifiCount && next.wifiCount < 3; ++i) {
            if (strcmp(config_.wifi[i].ssid, pendingNetwork_.ssid) != 0)
              next.wifi[next.wifiCount++] = config_.wifi[i];
          }
          saved = configStore_.save(next, next) == ConfigStore::Save::OK;
        }
        if (saved) {
          publishConfig(next, true);
          wifiSettings_.showList();
          for (unsigned i = 0; i < wifiSettings_.count; ++i)
            wifiSettings_.networks[i].saved = savedWifi(wifiSettings_.networks[i].ssid) != nullptr;
          wifiSettings_.notice = "Wi-Fiを変更しました";
          if (initial) {
            setupHelp_ = true;
            wifiSettings_.page = WifiSettings::Page::Closed;
          }
          wifiWork_ = WifiWork::Idle;
        } else {
          wifiSettings_.page = WifiSettings::Page::Password;
          wifiSettings_.notice = "保存できませんでした。以前の設定に戻します。";
          wifiWork_ = WifiWork::Restore;
        }
        volatile auto* bytes = reinterpret_cast<volatile uint8_t*>(&next);
        for (size_t i = 0; i < sizeof(next); ++i)
          bytes[i] = 0;
      } else {
        wifiSettings_.page = WifiSettings::Page::Password;
        wifiSettings_.notice = "接続できませんでした。パスワードを確認してください。";
        wifiWork_ = WifiWork::Idle;
      }
      wipeWifiCandidate();
    } else {
      return;
    }
    redraw();
  }

  void handleWifiInput(WifiSettings::Input input) {
    switch (input.action) {
      case WifiSettings::Action::Back:
        if (wifiSettings_.page == WifiSettings::Page::Password)
          wifiSettings_.showList();
        else if (wifiSettings_.page == WifiSettings::Page::List)
          wifiSettings_.page = WifiSettings::Page::Closed;
        break;
      case WifiSettings::Action::Scan:
        wifiSettings_.showList();
        requestWifiScan();
        break;
      case WifiSettings::Action::Select:
        if (input.index < wifiSettings_.count) {
          wifiSettings_.choose(input.index);
          if (config_.wifiCount == 3 && !wifiSettings_.networks[input.index].saved)
            wifiSettings_.notice = "新しいWi-Fiを保存すると、最優先度が低い1件を置き換えます。";
        }
        break;
      case WifiSettings::Action::Submit:
        submitWifi(false);
        break;
      case WifiSettings::Action::UseSaved:
        submitWifi(true);
        break;
      default:
        break;
    }
    redraw();
  }

  void handleTap(int x, int y, uint32_t now) {
    if (wifiSettings_.page != WifiSettings::Page::Closed) {
      handleWifiInput(wifiSettings_.tap(x, y));
      return;
    }
    if (!configured_) {
      if (screen_.bottomAligned(setupButton_).has(x, y)) {
        setupHelp_ = !setupHelp_;
        redraw();
      } else if (networkTask_ && screen_.footer(WifiSettings::Entry).has(x, y)) {
        openWifiSettings();
        redraw();
      }
      return;
    }
    if (diagnostic_) {
      if (screen_.footer(tab5::diagnostic).has(x, y)) {
        diagnostic_ = false;
        trafficVisibleRequested_ = trafficMode_;
        weatherVisibleRequested_ = weatherMode_;
        if (trafficMode_ && !trafficData().common.valid)
          requestVisibleTraffic();
        redraw();
      } else if (screen_.footer(tab5::refresh).has(x, y)) {
        usbWindow_ = true;
        usbUntil_ = now + 60000;
        nonce_[0] = 0;
        lastReady_ = 0;
        drawDiagnostic();
      } else if (configured_ && networkTask_ && !clearPending_ && screen_.footer(WifiSettings::Entry).has(x, y)) {
        openWifiSettings();
        redraw();
      }
      return;
    }
    if (weatherMode_ && jmaChartZoomed_ && weatherPage_ == WeatherPage::JmaChart) {
      jmaChartZoomed_ = false;
      redraw();
      return;
    }
    if (trafficNav.has(x, y)) {
      if (trafficMode_) {
        if (trafficPage_ != TrafficPage::Overview) {
          showTrafficPage(TrafficPage::Overview);
          redraw();
        }
        return;
      }
      trafficMode_ = true;
      showTrafficPage(TrafficPage::Overview);
      weatherMode_ = false;
      weatherVisibleRequested_ = false;
      favoritePage_ = FavoritePage::Closed;
      favoriteViewing_ = false;
      favoriteViewingRequested_ = false;
      trafficVisibleRequested_=true;
      requestVisibleTraffic();
      redraw(); return;
    }
    if (marketNav.has(x, y) || weatherNav.has(x, y)) {
      const bool enterWeather = weatherNav.has(x, y);
      if (enterWeather && weatherMode_) { if (!weatherOverview_) { weatherOverview_=true; redraw(); } return; }
      favoriteRequestGeneration_.fetch_add(1);
      trafficVisibleRequested_=false;
      auto pendingTraffic=favoriteWorkRequested_.load();
      if(pendingTraffic==FavoriteWork::TrafficIncidents)
        favoriteWorkRequested_.compare_exchange_strong(pendingTraffic,FavoriteWork::None);
      trafficMode_=false;
      weatherMode_ = enterWeather;
      if(weatherMode_) weatherOverview_=true;
      weatherVisibleRequested_ = weatherMode_;
      favoritePage_ = FavoritePage::Closed;
      favoriteViewing_ = false;
      favoriteViewingRequested_ = false;
      if (weatherMode_) {
        weatherFailed_ = false;
        weatherPage_ = WeatherPage::Current;
        requestWeatherWork();
      } else {
        refreshRequested_ = true;
      }
      redraw();
      return;
    }
    if (screen_.footer(tab5::diagnostic).has(x, y) && (trafficMode_ || weatherMode_)) {
      diagnostic_ = true;
      trafficVisibleRequested_ = false;
      weatherVisibleRequested_ = false;
      redraw();
      return;
    }
    if (favoritePage_ != FavoritePage::Closed) {
      handleFavoritesTap(x, y);
      return;
    }
    if (trafficMode_) {
      if (trafficRefresh.has(x, y)) {
        if (loadingMarker() == LoadingMarker::None) {
          requestVisibleTraffic();
          redraw();
        }
        return;
      }
      if (trafficPage_ != TrafficPage::Overview && screen_.footer(trafficBack).has(x, y)) {
        if (trafficPage_ == TrafficPage::Incidents && trafficRoadIndex_ >= 0)
          showTrafficPage(TrafficPage::Roads, trafficRoadIndex_ / screen_.trafficRoadRows());
        else
          showTrafficPage(TrafficPage::Overview);
        redraw();
        return;
      }
      if (!trafficDataReady()) return;
      if (trafficPage_ != TrafficPage::Overview) {
        if (screen_.footer(trafficPrevious).has(x, y) && trafficListPage_ > 0) {
          --trafficListPage_;
          redraw();
          return;
        }
        if (screen_.footer(trafficNext).has(x, y) && trafficListPage_ + 1 < trafficPageCount()) {
          ++trafficListPage_;
          redraw();
          return;
        }
      }
      if (trafficPage_ == TrafficPage::Overview) {
        if (trafficRoadsButton.has(x, y)) {
          showTrafficPage(TrafficPage::Roads);
          redraw();
          return;
        }
        if (trafficAllButton.has(x, y)) {
          showTrafficPage(TrafficPage::Incidents);
          redraw();
          return;
        }
        for (int i = 0; i < 3; ++i) {
          if (trafficTile(i).has(x, y)) {
            showTrafficPage(TrafficPage::Incidents);
            trafficCategoryFilter_ = i + 1;
            redraw();
            return;
          }
        }
      } else if (trafficPage_ == TrafficPage::Roads) {
        for (int row = 0; row < screen_.trafficRoadRows(); ++row) {
          const int index = trafficListPage_ * screen_.trafficRoadRows() + row;
          if (index < trafficData().roadCount && trafficRoadRow(row).has(x, y)) {
            showTrafficPage(TrafficPage::Incidents);
            trafficRoadIndex_ = index;
            strlcpy(trafficRoadNumber_, trafficData().roads[index].roadNumber, sizeof(trafficRoadNumber_));
            redraw();
            return;
          }
        }
      }
      return;
    }
    if (weatherMode_ && weatherOverview_) {
      if (screen_.weatherOverviewCard(false).has(x, y) || screen_.weatherOverviewCard(true).has(x, y)) {
        weatherOverview_ = false;
        weatherPage_ = screen_.weatherOverviewCard(false).has(x, y) ? WeatherPage::Current : WeatherPage::Hourly;
        redraw();
        return;
      }
    }
    if (weatherMode_ && y >= 104 && y < 158) {
      weatherOverview_=false;
      if (x >= 40 && x < 264) weatherPage_ = WeatherPage::Current;
      else if (x >= 280 && x < 504) weatherPage_ = WeatherPage::Hourly;
      else if (x >= 520 && x < 744) weatherPage_ = WeatherPage::Daily;
      else if (x >= 760 && x < 984) weatherPage_ = WeatherPage::JmaOverview;
      else if (x >= 1000 && x < 1224) weatherPage_ = WeatherPage::JmaChart;
      else return;
      if (weatherPage_ == WeatherPage::JmaOverview && !jmaOverviewLoaded_)
        requestJmaWork(FavoriteWork::JmaOverview);
      if (weatherPage_ == WeatherPage::JmaChart && !jmaChartLoaded_)
        requestJmaWork(FavoriteWork::JmaChart);
      redraw();
      return;
    }
    if (weatherMode_ && screen_.footer(tab5::refresh).has(x, y)) {
      weatherFailed_ = false;
      requestWeatherWork();
      redraw();
      return;
    }
    if (weatherMode_ && weatherPage_ == WeatherPage::JmaOverview) {
      if (tab5::Rect{1016, 204, 190, 46}.has(x, y)) {
        jmaOverviewLoaded_ = false;
        requestJmaWork(FavoriteWork::JmaOverview);
      } else if (screen_.bottomAligned({72, 540, 190, 48}).has(x, y) && jmaOverviewPage_ > 0) {
        --jmaOverviewPage_;
      } else if (screen_.bottomAligned({1016, 540, 190, 48}).has(x, y)) {
        ++jmaOverviewPage_;
      } else return;
      redraw();
      return;
    }
    if (weatherMode_ && weatherPage_ == WeatherPage::JmaChart) {
      if (tab5::Rect{956, 176, 250, 52}.has(x, y)) {
        requestJmaWork(FavoriteWork::JmaChart);
      } else if (tab5::Rect{54, 176, 270, 52}.has(x, y) || (y >= 228 && y < screen_.height - 104 && x >= 40 && x < 1238)) {
        jmaChartZoomed_ = true;
      } else return;
      redraw();
      return;
    }
    auto target = tab5::hit(x, y, screen_);
    if (target.hit == tab5::Hit::None)
      return;
    if (weatherMode_) {
      if (target.hit == tab5::Hit::Diagnostic) {
        diagnostic_ = true;
      }
      redraw();
      return;
    }
    selection_.interact(now);
    switch (target.hit) {
      case tab5::Hit::FX:
        selection_.choose(tab5::Symbol::USDJPY, now);
        page_ = 0;
        break;
      case tab5::Hit::Pin:
        selection_.toggle();
        break;
      case tab5::Hit::Auto:
        selection_.reset();
        page_ = 0;
        break;
      case tab5::Hit::D5:
        period_ = 5;
        break;
      case tab5::Hit::D20:
        period_ = 20;
        break;
      case tab5::Hit::D60:
        period_ = 60;
        break;
      case tab5::Hit::Refresh:
        requestRefresh(now);
        break;
      case tab5::Hit::Favorites:
        favoritePage_ = FavoritePage::List;
        favoriteViewing_ = false;
        favoriteViewingRequested_ = false;
        requestFavoriteWork(FavoriteWork::List);
        break;
      case tab5::Hit::Page:
        {
          const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
          const int favoritePages = favorites_.count ? (favorites_.count + 4) / 5 : 0;
          const int totalPages = std::max(1, marketPages + favoritePages);
          if (totalPages > 1) page_ = (page_ + 1) % totalPages;
        }
        break;
      case tab5::Hit::Diagnostic:
        diagnostic_ = !diagnostic_;
        if (diagnostic_)
          drawDiagnostic();
        else
          redraw();
        return;
      case tab5::Hit::Row: {
        const auto rows = tab5::visibleRows(selection_.current(), board_.extraUS);
        const int marketPages = std::max(1, rows.pageCount());
        if (page_ >= marketPages) {
          const int index = (page_ - marketPages) * 5 + target.index;
          if (index >= 0 && index < favorites_.count) {
            const auto& item = favorites_.items[index];
            favoriteViewing_ = false;
            favoriteDetailFromBoard_ = true;
            copyUtf8(favoriteTicker_, sizeof(favoriteTicker_), item.ticker);
            copyUtf8(favoriteName_, sizeof(favoriteName_), item.name);
            favoriteQuote_ = tab5::Quote{};
            favoriteQuoteLoading_ = true;
            favoriteQuoteFailed_ = false;
            favoriteViewing_ = true;
            favoritePage_ = FavoritePage::Detail;
            requestFavoriteWork(FavoriteWork::Quote, item.ticker);
          }
        } else {
          tab5::Symbol sym;
          if (rows.at(page_, target.index, sym)) {
            selection_.choose(sym, now);
            page_ = 0;
          }
        }
        break;
      }
      default:
        break;
    }
    redraw();
  }
  void keyboardAction(uint8_t key, uint32_t now) {
    tab5::Symbol symbol;
    bool selected = true;
    switch (key) {
      case 0x1e:
        symbol = tab5::Symbol::N225;
        break;
      case 0x1f:
        symbol = tab5::Symbol::TOPX;
        break;
      case 0x20:
        symbol = tab5::Symbol::GSPC;
        break;
      case 0x21:
        symbol = tab5::Symbol::IXIC;
        break;
      case 0x22:
        symbol = tab5::Symbol::SOX;
        break;
      case 0x23:
        symbol = tab5::Symbol::VIX;
        break;
      case 0x24:
        symbol = tab5::Symbol::USDJPY;
        break;
      case 0x25:
        symbol = tab5::Symbol::DJI;
        break;
      case 0x26:
        symbol = tab5::Symbol::NDX;
        break;
      case 0x27:
        symbol = tab5::Symbol::NYFANG;
        break;
      case 0x29:
        selection_.reset();
        page_ = 0;
        break;
      case 0x2c:
        selection_.toggle();
        break;
      case 0x15:
        requestRefresh(now);
        break;
      case 0x09:
        favoritePage_ = FavoritePage::List;
        favoriteViewing_ = false;
        favoriteViewingRequested_ = false;
        requestFavoriteWork(FavoriteWork::List);
        break;
      case 0x0c:
        diagnostic_ = !diagnostic_;
        break;
      case 0x50:
        period_ = period_ == 5 ? 20 : period_ == 20 ? 60 : 5;
        break;
      case 0x4f:
        period_ = period_ == 60 ? 20 : period_ == 20 ? 5 : 60;
        break;
      default:
        selected = false;
        break;
    }
    if (selected && key >= 0x1e && key <= 0x27) {
      if (board_.quoteIndex(symbol) >= 0)
        selection_.choose(symbol, now);
      page_ = 0;
    }
    if (selected)
      redraw();
  }
 public:
  void begin() {
    restartedForNetwork_ = esp_reset_reason() == ESP_RST_SW && networkRestartMarker == networkRestartSignature;
    networkRestartMarker = 0;
    platformReady_ = platform_.begin();
    if (!platformReady_) {
      platform_.serial().println("MIRUBA: display initialization failed");
      return;
    }
    auto& d = platform_.display();
    screen_ = {static_cast<int16_t>(d.width()), static_cast<int16_t>(d.height())};
    platform_.setBrightness(brightness_);
    drawSplash(d, restartedForNetwork_);
    platform_.update();
    constexpr uint32_t splashDurationMs = 1000;
    const uint32_t splashStarted = millis();
    clockLayer_.setPsram(true);
    clockLayer_.setColorDepth(16);
    clockLayer_.createSprite(222, 46);
    chartLayer_.setPsram(true);
    chartLayer_.setColorDepth(16);
    chartLayer_.createSprite(640, 144 + screen_.height - 720);
    platform_.beginWireless();
    sntp_set_time_sync_notification_cb(onTimeSynchronized);
    const bool keyboardReady = platform_.beginKeyboard();
    wifiSettings_.setScreen(screen_, keyboardReady);
    loadConfig();
    platform_.setBrightness(brightness_);
    appliedBrightness_ = brightness_;
    configMutex_ = xSemaphoreCreateMutex();
    networkQueue_ = xQueueCreate(1, sizeof(NetworkMessage*));
    jmaChartBuffers_[0] = static_cast<uint8_t*>(heap_caps_malloc(262144, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    jmaChartBuffers_[1] = static_cast<uint8_t*>(heap_caps_malloc(262144, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (networkQueue_ && configMutex_)
      xTaskCreatePinnedToCore(networkTaskEntry, "miruba-net", 32768, this, 1, &networkTask_,
                              tskNO_AFFINITY);
    if (configured_ && networkTask_)
      favoriteWorkRequested_ = FavoriteWork::BackgroundSummary;
    selection_.market(board_.focus);
    if (!configured_ && !config_.wifiCount && networkTask_)
      openWifiSettings();
    const uint32_t splashElapsed = millis() - splashStarted;
    if (splashElapsed < splashDurationMs)
      delay(splashDurationMs - splashElapsed);
    redraw();
  }
  void tick(uint32_t now) {
    if (!platformReady_) return;
    auto operationStarted = watchedNetworkOperation_.load();
    if (tab5::NetworkRecovery::operationStalled(operationStarted, now) &&
        watchedNetworkOperation_.compare_exchange_strong(operationStarted, 0))
      restartForNetwork();
    if (rateLimitUntil_ && static_cast<int32_t>(now - rateLimitUntil_) >= 0)
      rateLimitUntil_ = 0;
    bool trafficExpired=false;
    if (trafficIncidentExpiresAt_ && static_cast<int32_t>(now - trafficIncidentExpiresAt_) >= 0) {
      expireTrafficIncidents(true); trafficIncidentExpiresAt_ = 0; trafficExpired = true;
    }
    if(trafficExpired && trafficMode_) redraw();
    const uint32_t trafficNextFetch = trafficIncidentNextFetchAt_;
    if (trafficMode_ && trafficVisibleRequested_.load() && trafficNextFetch &&
        static_cast<int32_t>(now - trafficNextFetch) >= 0 &&
        favoriteWorkRequested_.load() == FavoriteWork::None &&
        favoriteFetchInFlight_.load() == FavoriteWork::None) {
      requestTraffic();
    }
    platform_.update();
    updateBrightness(now);
    serviceWifiSettings();
    const auto detail = platform_.touch();
    serviceUSB(now);
    if (usbWindow_ && static_cast<int32_t>(now - usbUntil_) >= 0) {
      usbWindow_ = false;
      nonce_[0] = 0;
      clearPending_ = false;
      clearHolding_ = false;
    }
    KeyEvent event;
    for (int i = 0; i < 16 && platform_.nextKey(event); ++i) {
      if (!event.key) continue;
      ++keyboardEvents_;
      if (wifiSettings_.page != WifiSettings::Page::Closed) {
        handleWifiInput(wifiSettings_.keyEvent(event.key, event.modifier));
      } else if (configured_) {
        if (favoritePage_ != FavoritePage::Closed)
          favoriteKeyboardAction(event.key, event.modifier);
        else
          keyboardAction(event.key, now);
      }
    }
    const bool onScreen = detail.x >= 0 && detail.x < screen_.width && detail.y >= 0 && detail.y < screen_.height;
    if (detail.pressed && !onScreen) {
      swallowTouch_ = true;
      touchWasDown_ = false;
      clearHolding_ = false;
      touchTarget_ = {tab5::Hit::None, -1};
    }
    if (detail.pressed && !swallowTouch_) {
      if (detail.count != 1 && wifiSettings_.page == WifiSettings::Page::Closed) {
        touchWasDown_ = false;
        clearHolding_ = false;
        touchTarget_ = {tab5::Hit::None, -1};
      } else if (!touchWasDown_ && dimmed_) {
        wakeUntil_ = now + 60000;
        updateBrightness(now);
        swallowTouch_ = true;
      } else if (!touchWasDown_) {
        ++touchPresses_;
        if (wifiSettings_.page == WifiSettings::Page::List) {
          listTouchX_ = detail.x;
          listTouchY_ = detail.y;
          listRawX_ = detail.rawX;
          listRawY_ = detail.rawY;
        }
        touchX_ = detail.x;
        touchY_ = detail.y;
        lastTouch_ = now;
        touchTarget_ = tab5::hit(touchX_, touchY_, screen_);
        touchWifiPage_ = wifiSettings_.page;
        touchLayout_ = lastDrawLayout_;
        touchFavoritePage_ = favoritePage_;
        touchWeatherPage_ = weatherPage_;
        touchTrafficPage_ = trafficPage_;
        touchMain_ = selection_.current();
        touchPage_ = page_;
        touchExtra_ = board_.extraUS;
        touchWasDown_ = true;
        clearHolding_ =
            clearPending_ && diagnostic_ && screen_.footer(tab5::refresh).has(touchX_, touchY_);
        if (clearHolding_)
          clearHoldStarted_ = now;
        if (touchWifiPage_ != WifiSettings::Page::Closed)
          handleTap(touchX_, touchY_, now);
      }
    } else if (!detail.pressed && swallowTouch_) {
      swallowTouch_ = false;
    } else if (touchWasDown_) {
      touchWasDown_ = false;
      const auto endTarget = tab5::hit(detail.x, detail.y, screen_);
      const bool samePosition = std::abs(detail.x - touchX_) <= 18 && std::abs(detail.y - touchY_) <= 18;
      const bool sameTarget = onScreen && touchLayout_ == lastDrawLayout_ &&
                              touchFavoritePage_ == favoritePage_ && touchWeatherPage_ == weatherPage_ &&
                              touchTrafficPage_ == trafficPage_ && endTarget.hit == touchTarget_.hit &&
                              endTarget.index == touchTarget_.index && samePosition;
      if (clearHolding_) {
        if (clearPending_ && diagnostic_ && sameTarget &&
            screen_.footer(tab5::refresh).has(detail.x, detail.y) && now - clearHoldStarted_ >= 5000)
          finishClear();
        clearHolding_ = false;
      } else if (detail.released && now - lastTouch_ <= 700 &&
                 touchWifiPage_ == WifiSettings::Page::Closed && wifiSettings_.page == touchWifiPage_) {
        if (sameTarget && touchMain_ == selection_.current() && touchPage_ == page_ &&
            touchExtra_ == board_.extraUS) {
          handleTap(detail.x, detail.y, now);
        }
      }
      touchTarget_ = {tab5::Hit::None, -1};
    }
    if (networkQueue_ && !touchWasDown_) {
      NetworkMessage* message = nullptr;
      if (xQueueReceive(networkQueue_, &message, 0) == pdTRUE && message) {
        bool repaint = false;
        if (message->configGeneration == configGeneration_) {
          repaint = std::strcmp(status_, message->status) != 0 || message->clearBoard;
          strlcpy(status_, message->status, sizeof(status_));
          if (message->clearBoard)
            clearBoard();
          if (message->retryAfter)
            rateLimitUntil_ = now + message->retryAfter * 1000u;
          if (message->hasBoard) {
            time_t utc = 0;
            time(&utc);
            if (tab5::acceptsBoard(board_, message->board, utc)) {
              const int oldMarketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
              const bool wasOnFavorites = page_ >= oldMarketPages;
              const int oldFavoritePage = wasOnFavorites ? page_ - oldMarketPages : 0;
              auto previous = selection_.current();
              board_ = message->board;
              repaint = true;
              selection_.market(board_.focus);
              const int newMarketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
              if (wasOnFavorites && favorites_.count) {
                const int favoritePages = (favorites_.count + 4) / 5;
                page_ = newMarketPages + std::min(oldFavoritePage, favoritePages - 1);
              } else if (previous != selection_.current() || wasOnFavorites) {
                page_ = 0;
              }
            } else {
              strlcpy(status_, "BOARD REJECTED", sizeof(status_));
              repaint = true;
            }
          }
          const auto favoriteResult = static_cast<FavoriteWork>(message->favoriteResultType);
          const bool favoriteResponseCurrent =
              message->favoriteGeneration == favoriteRequestGeneration_.load();
          const bool trafficResponseCurrent = favoriteResult == FavoriteWork::TrafficIncidents &&
              message->trafficGeneration == trafficGeneration_;
          if (trafficResponseCurrent) {
            if (message->trafficRetryAfter)
              trafficIncidentNextFetchAt_ = now + message->trafficRetryAfter * 1000u;
            trafficIncidentWaiting_ = message->trafficRateLimited || !message->hasTrafficIncidents;
            if (message->trafficUnauthorized) {
              trafficIncidents_.reset();
              trafficIncidentExpiresAt_ = trafficIncidentNextFetchAt_ = 0;
              trafficIncidentExpired_ = trafficIncidentWaiting_ = false;
            } else if (message->hasTrafficIncidents && message->trafficIncidents) {
              const auto& incoming = *message->trafficIncidents;
              const bool incomingSuccess = incoming.common.status != tab5::TrafficStatus::Unavailable &&
                  incoming.common.status != tab5::TrafficStatus::Disabled && incoming.common.fetchedAt[0];
              const bool retainedSuccess = trafficData().common.valid &&
                  trafficData().common.status != tab5::TrafficStatus::Unavailable &&
                  trafficData().common.status != tab5::TrafficStatus::Disabled && trafficData().common.fetchedAt[0];
              const bool incomingDisabled = incoming.common.status == tab5::TrafficStatus::Disabled;
              if (incomingSuccess || !retainedSuccess || incomingDisabled) trafficIncidents_ = message->trafficIncidents;
              if (incomingSuccess && trafficRoadNumber_[0]) {
                trafficRoadIndex_ = -1;
                for (uint16_t i = 0; i < trafficData().roadCount; ++i) {
                  if (!std::strcmp(trafficData().roads[i].roadNumber, trafficRoadNumber_)) {
                    trafficRoadIndex_ = i;
                    break;
                  }
                }
                if (trafficRoadIndex_ < 0) showTrafficPage(TrafficPage::Roads);
              }
              int64_t expiry = 0, next = 0;
              const int64_t wallNow = time(nullptr);
              const auto& snapshot = trafficData().common;
              const bool hasExpiry = tab5::detail::timestamp(snapshot.displayUntil, expiry) && expiry > 0;
              const bool hasNext = tab5::detail::timestamp(incoming.common.nextFetchAt, next) && next > 0;
              trafficIncidentExpired_ = false;
              trafficIncidentExpiresAt_ = hasExpiry && expiry > wallNow ? now + static_cast<uint32_t>(expiry - wallNow) * 1000u : 0;
              trafficIncidentNextFetchAt_ = hasNext ? now + static_cast<uint32_t>(std::max<int64_t>(0, next - wallNow)) * 1000u : 0;
              trafficIncidentWaiting_ = !incomingSuccess && !incomingDisabled && retainedSuccess;
              if (incomingDisabled) {
                trafficIncidentExpiresAt_ = trafficIncidentNextFetchAt_ = 0;
              } else if (hasExpiry && expiry <= wallNow) {
                expireTrafficIncidents(true);
              }
            }
            if (favoriteWork_ == FavoriteWork::TrafficIncidents) favoriteWork_ = FavoriteWork::None;
            repaint = repaint || trafficMode_;
          }
          if (favoriteResponseCurrent && favoriteResult == FavoriteWork::Weather) {
            if (message->hasWeather) {
              weather_ = message->weather;
              weatherLoaded_ = true;
              weatherFailed_ = false;
            } else if (message->weatherFailed) {
              weatherFailed_ = true;
            }
            favoriteWork_ = FavoriteWork::None;
            repaint = repaint || weatherMode_;
          }
          if (favoriteResponseCurrent && favoriteResult == FavoriteWork::JmaOverview) {
            if (message->hasJmaOverview) {
              jmaOverview_ = message->jmaOverview;
              jmaOverviewLoaded_ = true;
              jmaOverviewFailed_ = false;
              jmaOverviewPage_ = 0;
            } else if (message->jmaOverviewFailed) {
              jmaOverviewFailed_ = true;
              jmaOverviewLoaded_ = true;
            }
            favoriteWork_ = FavoriteWork::None;
            repaint = repaint || weatherMode_;
          }
          if (favoriteResponseCurrent && favoriteResult == FavoriteWork::JmaChart) {
            if (message->jmaChartReady) {
              jmaChartPublishedSlot_.store(1 - jmaChartPublishedSlot_.load(std::memory_order_relaxed),
                                           std::memory_order_release);
              jmaChartLength_ = message->jmaChartLength;
              strlcpy(jmaChartObservedAt_, message->jmaChartObservedAt, sizeof(jmaChartObservedAt_));
              jmaChartLoaded_ = true;
              jmaChartFailed_ = false;
            } else if (message->jmaChartFailed) {
              jmaChartFailed_ = true;
              jmaChartLoaded_ = true;
            }
            favoriteWork_ = FavoriteWork::None;
            repaint = repaint || weatherMode_;
          }
          const bool favoritesRequestStillVisible =
              favoriteResult == FavoriteWork::BackgroundSummary ||
              (favoriteResult == FavoriteWork::List && favoritePage_ == FavoritePage::List) ||
              ((favoriteResult == FavoriteWork::Add || favoriteResult == FavoriteWork::Search) &&
               favoritePage_ == FavoritePage::Results) ||
              (favoriteResult == FavoriteWork::Remove && favoritePage_ == FavoritePage::Detail);
          if (favoriteResponseCurrent && message->hasFavorites && favoritesRequestStillVisible) {
            bool backgroundChanged = false;
            if (favoriteResult == FavoriteWork::BackgroundSummary ||
                message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::List) ||
                message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::Add) ||
                message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::Remove)) {
              if (favoriteResult == FavoriteWork::BackgroundSummary &&
                  std::memcmp(&favorites_, &message->favorites, sizeof(favorites_)) != 0)
                backgroundChanged = true;
              favorites_ = message->favorites;
            } else
              tickerResults_ = message->favorites;
            favoriteWork_ = FavoriteWork::None;
            if (message->hasFavoriteSummary) {
              if (std::memcmp(&favoriteSummary_, &message->favoriteSummary, sizeof(favoriteSummary_)) != 0)
                backgroundChanged = true;
              favoriteSummary_ = message->favoriteSummary;
            }
            if (favoriteResult == FavoriteWork::BackgroundSummary) {
              const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
              const int favoritePages = favorites_.count ? (favorites_.count + 4) / 5 : 0;
              if (page_ >= marketPages + favoritePages) {
                page_ = favorites_.count ? marketPages + favoritePages - 1 : marketPages - 1;
                backgroundChanged = true;
              }
            } else if (message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::List) ||
                message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::Add) ||
                message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::Remove)) {
              favoritePage_ = FavoritePage::List;
              const int perPage = screen_.favoriteRows(false);
              const uint8_t pages = std::max<uint8_t>(1, (favorites_.count + perPage - 1) / perPage);
              if (favoriteListPage_ >= pages) favoriteListPage_ = pages - 1;
              if (message->favoriteResultType == static_cast<uint8_t>(FavoriteWork::Remove)) {
                favoriteViewing_ = false;
                favoriteViewingRequested_ = false;
              }
              if (favoriteResult == FavoriteWork::Add || favoriteResult == FavoriteWork::Remove) {
                FavoriteWork expected = FavoriteWork::None;
                favoriteWorkRequested_.compare_exchange_strong(expected, FavoriteWork::BackgroundSummary);
              }
            } else {
              favoritePage_ = FavoritePage::Results;
              tickerResultsPage_ = 0;
            }
            if (favoriteResult != FavoriteWork::BackgroundSummary || backgroundChanged)
              repaint = true;
          }
          const bool quoteMatchesSelection =
              std::strcmp(message->favoriteQuote.ticker, favoriteTicker_) == 0;
          if (favoriteResponseCurrent && message->hasFavoriteQuote && quoteMatchesSelection &&
              favoritePage_ == FavoritePage::Detail && favoriteViewing_) {
            favoriteQuote_ = message->favoriteQuote;
            copyUtf8(favoriteName_, sizeof(favoriteName_), message->favoriteName);
            favoriteQuoteLoading_ = false;
            favoriteQuoteFailed_ = false;
            favoriteViewing_ = true;
            favoriteViewingRequested_ = true;
            favoritePage_ = FavoritePage::Detail;
            favoriteWork_ = FavoriteWork::None;
            repaint = true;
          }
          if (favoriteResponseCurrent && favoriteResult == FavoriteWork::Quote &&
              message->favoriteRequestResult && !message->hasFavoriteQuote &&
              favoritePage_ == FavoritePage::Detail && favoriteViewing_ &&
              std::strcmp(favoriteRequestTicker_, favoriteTicker_) == 0) {
            favoriteQuoteLoading_ = false;
            favoriteQuoteFailed_ = true;
            repaint = true;
          }
          if (favoriteResponseCurrent && message->favoriteRequestResult &&
              favoriteResult != FavoriteWork::BackgroundSummary) {
            favoriteWork_ = FavoriteWork::None;
            repaint = true;
          }
        }
        freeNetworkMessage(message);
        if (repaint && wifiSettings_.page == WifiSettings::Page::Closed)
          redraw();
      }
    }
    if (!touchWasDown_) {
      if (loadingMarker() != drawnLoading_)
        redraw();
      else if (drawnLoading_ != LoadingMarker::None && millis() - spinnerDrawnAt_ >= 120)
        drawLoadingMarker(millis(), false);
    }
    const bool wasPeek = selection_.mode() == tab5::Mode::Peek;
    selection_.tick(now);
    if (wasPeek && selection_.mode() != tab5::Mode::Peek) {
      const int marketPages = std::max(1, tab5::visibleRows(selection_.current(), board_.extraUS).pageCount());
      if (page_ < marketPages) page_ = 0;
      if (configured_ && !diagnostic_ && wifiSettings_.page == WifiSettings::Page::Closed)
        redraw();
    }
    if (now - lastClock_ >= 1000) {
      lastClock_ = now;
      if (wifiSettings_.page != WifiSettings::Page::Closed)
        return;
      if (!configured_)
        drawSetupClock();
      else if (diagnostic_)
        drawDiagnosticUptime();
      else if (!(weatherMode_ && jmaChartZoomed_ && weatherPage_ == WeatherPage::JmaChart)) {
        drawClock();
        if (!weatherMode_ && !trafficMode_ && selection_.mode() == tab5::Mode::Peek && favoritePage_ == FavoritePage::Closed)
          drawAutomaticControl();
      }
    }
    if (configured_ && !diagnostic_ && wifiSettings_.page == WifiSettings::Page::Closed)
      drawBatteryIndicator(jmaChartZoomed_ && weatherMode_ && weatherPage_ == WeatherPage::JmaChart);
  }
};
}  // namespace miruba
