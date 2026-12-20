#include "../firmware/shared/Layout.hpp"
#include <cassert>
#include <initializer_list>
using namespace tab5;
int main(){
  constexpr auto topLeft = landscapeFromPortrait(0, 1279, 800, 1280);
  constexpr auto topRight = landscapeFromPortrait(0, 0, 800, 1280);
  constexpr auto bottomLeft = landscapeFromPortrait(799, 1279, 800, 1280);
  constexpr auto bottomRight = landscapeFromPortrait(799, 0, 800, 1280);
  constexpr auto center = landscapeFromPortrait(400, 639, 800, 1280);
  assert(topLeft.x == 0 && topLeft.y == 0);
  assert(topRight.x == 1279 && topRight.y == 0);
  assert(bottomLeft.x == 0 && bottomLeft.y == 799);
  assert(bottomRight.x == 1279 && bottomRight.y == 799);
  assert(center.x == 640 && center.y == 400);
  assert(landscapeFromPortrait(800, 0, 800, 1280).x == -1);
  assert(landscapeFromPortrait(0, 1280, 800, 1280).y == -1);
  assert(tab5Screen.marketButton(0).y == 640);
  assert(d1001Screen.marketButton(0).y == 720);
  assert(d1001Screen.marketButton(0).has(24, 720));
  assert(!d1001Screen.marketButton(0).has(168, 720));
  assert(!d1001Screen.marketButton(0).has(24, 784));
  for (auto screen : {tab5Screen, d1001Screen}) {
    for (bool results : {false, true}) {
      const int count = screen.favoriteRows(results);
      for (int i = 0; i < count; ++i) {
        const auto r = screen.favoriteRow(i, results);
        assert(r.has(r.x, r.y));
        assert(!r.has(r.x+r.w, r.y));
        assert(!r.has(r.x, r.y+r.h));
        assert(r.y + r.h <= screen.bottomAligned({40,560,208,64}).y);
      }
    }
    for (int i = 0; i < 5; ++i) {
      const auto box = row(i, screen);
      assert(box.has(box.x, box.y));
      assert(hit(box.x, box.y, screen).hit == Hit::Row);
      assert(hit(box.x, box.y, screen).index == i);
      assert(hit(box.x, box.y + box.h, screen).hit == Hit::None);
      assert(box.y + box.h <= screen.height - 80);
    }
  }
  assert(tab5Screen.favoriteRows(false) == 6 && d1001Screen.favoriteRows(false) == 7);
  assert(tab5Screen.favoriteRows(true) == 8 && d1001Screen.favoriteRows(true) == 9);
  assert(tab5Screen.trafficRoadRows() == 4 && d1001Screen.trafficRoadRows() == 5);
  assert(hit(24,720,d1001Screen).hit == Hit::Auto);
  assert(hit(167,783,d1001Screen).hit == Hit::Auto);
  assert(hit(168,720,d1001Screen).hit == Hit::None);
  assert(hit(24,784,d1001Screen).hit == Hit::None);
  assert(hit(-1,720,d1001Screen).hit == Hit::None);
  for(int i=0;i<5;i++){
    auto r=row(i); assert(hit(r.x,r.y).index==i);
    assert(hit(r.x+r.w-1,r.y+r.h-1).index==i);
    assert(hit(r.x+r.w,r.y).hit==Hit::None);
    assert(hit(r.x,r.y+r.h).hit==Hit::None);
  }
  assert(hit(887,0).hit==Hit::None && hit(888,0).hit==Hit::FX);
  struct Control { Rect box; Hit target; };
  const Control footer[] = {
    {automatic, Hit::Auto}, {period5, Hit::D5}, {period20, Hit::D20}, {period60, Hit::D60},
    {refresh, Hit::Refresh}, {pages, Hit::Page}, {favorites, Hit::Favorites}, {diagnostic, Hit::Diagnostic},
  };
  for (const auto& [box, target] : footer) {
    assert(hit(box.x, box.y).hit == target);
    assert(hit(box.x + box.w - 1, box.y + box.h - 1).hit == target);
    assert(hit(box.x + box.w, box.y).hit == Hit::None);
    assert(hit(box.x, box.y + box.h).hit == Hit::None);
  }
  for (const auto screen : {tab5Screen, d1001Screen}) {
    for (const auto& [base, target] : footer) {
      const auto box = screen.footer(base);
      assert(hit(box.x + box.w / 2, box.y + box.h / 2, screen).hit == target);
      assert(hit(box.x, box.y, screen).hit == target);
      assert(hit(box.x + box.w - 1, box.y + box.h - 1, screen).hit == target);
      assert(hit(box.x - 1, box.y, screen).hit != target);
      assert(hit(box.x + box.w, box.y, screen).hit != target);
      assert(hit(box.x, box.y - 1, screen).hit != target);
      assert(hit(box.x, box.y + box.h, screen).hit != target);
    }
    for (bool upcoming : {false, true}) {
      const auto card = screen.weatherOverviewCard(upcoming);
      assert(card.x >= 0 && card.y >= 0);
      assert(card.x + card.w <= screen.width && card.y + card.h < screen.height - 80);
      assert(card.has(card.x, card.y));
      assert(!card.has(card.x + card.w, card.y));
      assert(!card.has(card.x, card.y + card.h));
    }
    assert(hit(screen.width, 0, screen).hit == Hit::None);
    assert(hit(24, screen.height, screen).hit == Hit::None);
  }
  assert(hit(540,108).hit==Hit::Pin);
  for(int flag=0;flag<2;flag++)for(int i=0;i<(flag?10:7);i++){
    auto main=static_cast<Symbol>(i);auto r=visibleRows(main,flag!=0);
    assert(r.count==5+3*flag+(main==Symbol::USDJPY?1:0));
    int n=0;Symbol s{};bool seen[10]={};
    for(int p=0;p<2;p++) for(int j=0;j<5;j++) if(r.at(p,j,s)){
      assert(s!=main&&s!=Symbol::USDJPY&&!seen[int(s)]);
      seen[int(s)]=true;n++;
    }
    assert(n==r.count&&!r.at(-1,1,s)&&!r.at(0,-1,s)&&!r.at(1,5,s));
  }
}
