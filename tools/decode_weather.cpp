#include "../firmware/MirubaTab5/src/Weather.hpp"

#include <iostream>
#include <iterator>
#include <string>

int main() {
  const std::string json(std::istreambuf_iterator<char>(std::cin), {});
  miruba::WeatherData weather{};
  if (!miruba::parseWeather(json.data(), json.size(), weather)) {
    std::cerr << "Invalid weather response\n";
    return 1;
  }
}
