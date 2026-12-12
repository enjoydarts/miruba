#include "../firmware/shared/Layout.hpp"
#include "../firmware/shared/Board.hpp"
#include <fstream>
#include <iostream>
#include <iterator>
#include <iomanip>
#include <string>

static const char* symbolName(tab5::Symbol symbol) {
  static const char* names[] = {"N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY", "DJI", "NDX", "NYFANG"};
  return names[static_cast<unsigned>(symbol)];
}

int main(int argc, char** argv) {
  if (argc < 2 || argc > 4) {
    std::cerr << "usage: decode_board FILE [TOUCH_X TOUCH_Y]\n";
    return 2;
  }
  std::ifstream input(argv[1], std::ios::binary);
  if (!input) { std::cerr << "cannot open input\n"; return 2; }
  std::string json((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
  tab5::Board board;
  if (!tab5::decodeBoard(json.data(), json.size(), board)) { std::cerr << "invalid board\n"; return 1; }
  const auto& quote = board.quotes[board.quoteIndex(board.focus)];
  std::cout << symbolName(board.focus) << ", ";
  if (quote.hasPrice) {
    const int64_t whole = quote.price / 10000;
    const int fraction = int((quote.price % 10000) / 100);
    std::string grouped;
    const std::string digits = std::to_string(whole);
    for (size_t i = 0; i < digits.size(); ++i) {
      grouped.push_back(digits[i]);
      if ((digits.size() - i - 1) % 3 == 0 && i + 1 < digits.size()) grouped.push_back(',');
    }
    std::cout << grouped << '.' << std::setw(2) << std::setfill('0') << fraction << std::setfill(' ');
    if (quote.hasChange) std::cout << ", " << (quote.changeBp >= 0 ? "+" : "") << std::fixed << std::setprecision(2) << (quote.changeBp / 100.0) << '%';
    else std::cout << ", --";
  } else std::cout << "missing, --";
  std::cout << " mode=" << (board.replay ? "replay" : "live") << '\n';
  if (argc == 4) {
    const auto target = tab5::hit(std::stoi(argv[2]), std::stoi(argv[3]));
    if (target.hit == tab5::Hit::Row) {
      tab5::Rows rows = tab5::visibleRows(board.focus, board.extraUS);
      tab5::Symbol selected;
      if (rows.at(0, target.index, selected)) std::cout << "selected=" << symbolName(selected) << '\n';
      else std::cout << "touch=none\n";
    } else if (target.hit == tab5::Hit::FX) std::cout << "selected=USDJPY\n";
    else std::cout << "selected=none\n";
  }
}
