#include "../firmware/MirubaTab5/src/ConfigStore.hpp"

#include <cassert>
#include <cstring>
#include <string>

using miruba::ConfigStore;
using miruba::DeviceConfig;

int main() {
  const std::string token(43, 'A');
  const std::string base = "{\"v\":1,\"url\":\"https://board.example.org:8443\",\"token\":\"" +
                           token + "\",\"wifi\":[{\"ssid\":\"相場\",\"password\":\"synthetic-only\"}]";
  auto save = [](ConfigStore& store, DeviceConfig& output, const std::string& json) {
    return store.save(reinterpret_cast<const uint8_t*>(json.data()), json.size(), output);
  };

  ConfigStore store;
  DeviceConfig config;
  assert(store.load(config) == ConfigStore::Load::Missing);
  const auto first = base + "}";
  assert(save(store, config, first) == ConfigStore::Save::OK);
  assert(config.brightness == 98 && config.wifiCount == 1 && config.rotation == -1 && config.night);
  assert(std::string(config.wifi[0].ssid) == "相場");
  assert(store.load(config) == ConfigStore::Load::Active);

  // The typed update preserves the API identity while replacing only Wi-Fi profiles.
  auto wifiUpdate = config;
  std::strcpy(wifiUpdate.wifi[0].ssid, "Office 2.4 GHz");
  std::strcpy(wifiUpdate.wifi[0].password, "new-secret");
  assert(ConfigStore::validWifiCredential(wifiUpdate.wifi[0]));
  assert(store.save(wifiUpdate, config) == ConfigStore::Save::OK);
  assert(std::string(config.origin) == "https://board.example.org:8443");
  assert(std::string(config.token) == token);
  assert(std::string(config.wifi[0].ssid) == "Office 2.4 GHz");
  assert(std::string(config.wifi[0].password) == "new-secret");
  assert(store.load(config) == ConfigStore::Load::Active);
  assert(std::string(config.wifi[0].ssid) == "Office 2.4 GHz");

  auto invalidWifi = config;
  std::strcpy(invalidWifi.wifi[0].password, "short");
  assert(!ConfigStore::validWifiCredential(invalidWifi.wifi[0]));
  assert(store.save(invalidWifi, config) == ConfigStore::Save::Invalid);
  invalidWifi = config;
  std::strcpy(invalidWifi.wifi[0].ssid, "duplicate");
  invalidWifi.wifiCount = 2;
  invalidWifi.wifi[1] = invalidWifi.wifi[0];
  assert(store.save(invalidWifi, config) == ConfigStore::Save::Invalid);
  assert(store.load(config) == ConfigStore::Load::Active);

  const std::string update = base + ",\"brightness\":12,\"rotation\":1,\"night\":false}\n";
  Preferences::failCommit = true;
  assert(save(store, config, update) == ConfigStore::Save::Storage);
  assert(store.load(config) == ConfigStore::Load::Active && config.brightness == 98);
  Preferences::failCommit = false;

  assert(save(store, config, update) == ConfigStore::Save::OK);
  assert(store.load(config) == ConfigStore::Load::Active && config.brightness == 12);
  assert(config.rotation == 1 && !config.night);

  assert(save(store, config, first + "{}") == ConfigStore::Save::Invalid);
  assert(save(store, config, base + ",\"other\":true}") == ConfigStore::Save::Invalid);
  assert(save(store, config, base + ",\"brightness\":null}") == ConfigStore::Save::Invalid);

  Preferences::values["cfgA"].back() ^= 1;
  assert(store.load(config) == ConfigStore::Load::Fallback && config.brightness == 98);
  Preferences::values["cfgB"].back() ^= 1;
  assert(store.load(config) == ConfigStore::Load::Missing);
  assert(store.clear() && Preferences::values.empty());
}
