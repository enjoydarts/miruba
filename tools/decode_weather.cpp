#include "../firmware/MirubaTab5/src/Weather.hpp"
#include "../firmware/MirubaTab5/src/JmaWeather.hpp"

#include <iostream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
  const std::string json(std::istreambuf_iterator<char>(std::cin), {});
  if (argc == 2 && std::string(argv[1]) == "--jma") {
    miruba::JmaOverview overview{};
    if (miruba::parseJmaOverview(json.data(), json.size(), overview)) return 0;
    std::cerr << "Invalid JMA overview response\n";
    return 1;
  }
  miruba::WeatherData weather{};
  if (!miruba::parseWeather(json.data(), json.size(), weather)) {
    std::cerr << "Invalid weather response\n";
    return 1;
  }
}
