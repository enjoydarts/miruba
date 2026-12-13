#include "../firmware/shared/Layout.hpp"
#include <cassert>
using namespace tab5;
int main(){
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
