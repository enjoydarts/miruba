#include "../firmware/shared/Selection.hpp"
#include <cassert>
using namespace tab5;
int main(){
  Selection app; app.market(Symbol::N225); assert(app.current()==Symbol::N225);
  app.choose(Symbol::SOX,100); app.market(Symbol::GSPC); app.tick(60099);
  assert(app.current()==Symbol::SOX);app.tick(60100);assert(app.current()==Symbol::GSPC);
  app.choose(Symbol::TOPX,80000);app.toggle();app.market(Symbol::N225);app.tick(180000);
  assert(app.current()==Symbol::TOPX);app.choose(Symbol::SOX,190000);assert(app.mode()==Mode::Pin);
  app.toggle();assert(app.current()==Symbol::N225);
  app.choose(Symbol::VIX,0xfffffff0u); app.tick(59983u);assert(app.mode()==Mode::Peek);
  assert(app.peekRemainingMs(59983u)==1);assert(app.peekRemainingMs(59984u)==0);
  app.tick(59984u);assert(app.mode()==Mode::Auto);assert(app.peekRemainingMs(59985u)==0);
  app.choose(Symbol::SOX,5);app.interact(30005);app.tick(60005);assert(app.mode()==Mode::Peek);
  app.tick(90005);assert(app.mode()==Mode::Auto);
}
