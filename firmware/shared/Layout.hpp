#pragma once
#include <stdint.h>
#include "Selection.hpp"
namespace tab5 {
struct Rect {
  int16_t x,y,w,h;
  constexpr bool has(int px,int py) const {
    return x<=px && px<x+w && y<=py && py<y+h;
  }
};
constexpr Rect fx{888,0,368,80}, pin{540,108,172,64}, automatic{24,640,144,64},
               period5{176,640,104,64},period20{288,640,104,64},period60{400,640,104,64},
               refresh{512,640,144,64}, pages{664,640,176,64}, favorites{848,640,176,64},
               diagnostic{1032,640,224,64};
constexpr Rect row(int index){return {752,static_cast<int16_t>(96+104*index),504,96};}
enum class Hit : uint8_t {None,FX,Pin,Auto,D5,D20,D60,Refresh,Page,Favorites,Diagnostic,Row};
struct Target { Hit hit; int index=-1; };
constexpr Target hit(int x,int y) {
  if(fx.has(x,y))return {Hit::FX};
  if(pin.has(x,y))return {Hit::Pin};
  if(automatic.has(x,y))return {Hit::Auto};
  if(period5.has(x,y))return {Hit::D5};
  if(period20.has(x,y))return {Hit::D20};
  if(period60.has(x,y))return {Hit::D60};
  if(refresh.has(x,y))return {Hit::Refresh};
  if(pages.has(x,y))return {Hit::Page};
  if(favorites.has(x,y))return {Hit::Favorites};
  if(diagnostic.has(x,y))return {Hit::Diagnostic};
  for(int k=0;k<5;++k)if(row(k).has(x,y))return {Hit::Row,k};
  return {Hit::None};
}
struct Rows {
  Symbol values[9]{};
  uint8_t count=0;
  int pageCount()const{return (count+4)/5;}
  bool at(int page,int line,Symbol& out) const {
    if(page<0 || page>=pageCount() || line<0 || line>=5 || page*5+line>=count)return false;
    out=values[page*5+line];return true;
  }
};
inline Rows visibleRows(Symbol main,bool extra){
  Rows result;
  // FX always has its own header. Quote IDs follow config/symbols.json.
  for(int i=0;i<(extra?10:7);++i){
    Symbol sym=static_cast<Symbol>(i);
    if(sym!=Symbol::USDJPY && sym!=main)result.values[result.count++]=sym;
  }
  return result;
}
}
