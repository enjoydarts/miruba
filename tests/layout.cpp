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
  assert(hit(1000,703).hit==Hit::Diagnostic && hit(1000,704).hit==Hit::None);
  assert(hit(290,650).hit==Hit::D5 && hit(540,108).hit==Hit::Pin);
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
