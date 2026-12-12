#include "../firmware/shared/Board.hpp"
#include <cassert>
#include <fstream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
  assert(argc == 2);
  std::ifstream input(argv[1], std::ios::binary);
  std::string json((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
  tab5::Board board;
  assert(tab5::decodeBoard(json.data(), json.size(), board));
  assert(board.valid && board.quoteCount == (board.extraUS ? 10 : 7));
  const auto originalCount = board.quoteCount;
  int index = board.quoteIndex(board.focus);
  assert(index >= 0);
  assert(board.quotes[index].hasPrice);
  std::string invalid = json;
  auto at = invalid.find("\"version\":1");
  assert(at != std::string::npos);
  invalid.replace(at, 11, "\"version\":2");
  assert(!tab5::decodeBoard(invalid.data(), invalid.size(), board));
  assert(board.valid && board.quoteCount == originalCount);
  invalid = json;
  auto invalidDate = invalid.find("2026-12-11");
  assert(invalidDate != std::string::npos);
  invalid.replace(invalidDate, 10, "2026-02-31");
  assert(!tab5::decodeBoard(invalid.data(), invalid.size(), board));
  assert(board.valid);

  tab5::Board previous = board;
  previous.replay = false;
  previous.sequence = 10;
  tab5::Board updated = previous;
  updated.sequence = 1;
  updated.generatedAt += 1;
  assert(tab5::acceptsBoard(previous, updated, updated.generatedAt));
  assert(!tab5::acceptsBoard(previous, updated, updated.generatedAt + 121));
  updated.quotes[index].day -= 1;
  assert(!tab5::acceptsBoard(previous, updated, updated.generatedAt));
}
