// Tab5 P4 only. Diagnostic sketch, not the terminal. See the guide before uploading.
// No secrets are compiled in. No server traffic. A164 optional, attached before boot.
#include <Arduino.h>
#include <initializer_list>
#include <M5Unified.h>
#include <M5GFX.h>
#include <WiFi.h>
#include <Wire.h>
#ifndef TAB5_PROBE_KBD
#define TAB5_PROBE_KBD 0
#endif
#if TAB5_PROBE_KBD
#include <M5UnitUnified.h>
#include <M5UnitUnifiedKEYBOARD.h>
#include <M5HAL.hpp>
#include <M5Utility.h>
m5::unit::UnitUnified Units;
m5::unit::UnitTab5Keyboard keyboard;
#endif
static bool hasKeyboard=false, sta=false, attempted=false;
static uint32_t lastStatus=0, joinedAt=0, lastByte=0;
static char line[104];
static size_t used=0;
static bool overflow=false;
static int markX=-1,markY=-1;
static uint32_t eventsSeen=0;
static bool setupKeyboard() {
#if TAB5_PROBE_KBD
  auto cfg=keyboard.config();
  cfg.mode=m5::unit::tab5_keyboard::Mode::HID;
  cfg.start_periodic=true;
  cfg.irq_pin=50;
  keyboard.config(cfg);
  Wire.end();  // Ext.Port1 on Tab5, never rebind M5.In_I2C.
  if(!Wire.begin(0,1,keyboard.component_config().clock)) return false;
  return Units.add(keyboard,Wire) && Units.begin();
#else
  return false;
#endif
}
static void clearInput() {
  memset(line,0,sizeof(line));used=0;overflow=false;
}
static void pollSerial() {
  // Probe-only format, ASCII SSID and WPA2 passphrase separated by TAB and terminated with LF.
  if((used||overflow) && uint32_t(millis()-lastByte)>5000) clearInput();
  for(int i=0;i<128 && Serial.available();++i){
    int c=Serial.read();
    if(c<0) break;
    lastByte=millis();
    if(c=='\r')continue;
    if(c=='\n'){
      line[used]=0;
      char *p=strchr(line,'\t');
      if(!attempted && !overflow && sta && p && p>line && p-line<=32 && strlen(p+1)>=8 && strlen(p+1)<=63){
        *p=0;
        WiFi.begin(line,p+1);
        attempted=true;joinedAt=millis();
        Serial.println("JOIN_STARTED");
      }else Serial.println("IGNORED");
      clearInput();
    }else if(c==0 || used>=sizeof(line)-1) overflow=true;
    else line[used++]=char(c);
  }
}
void setup(){
  M5.begin();
  Serial.begin(115200);
  M5.setTouchButtonHeightByRatio(100);
  auto &lcd=M5.Display;
  if(lcd.height()>lcd.width())lcd.setRotation(3);
  lcd.setBrightness(112);
  lcd.fillScreen(TFT_BLACK);
  lcd.setTextColor(TFT_WHITE,TFT_BLACK);
  lcd.setFont(&fonts::lgfxJapanGothic_32);
  lcd.setCursor(64,70);
  lcd.print("Miruba   診断   日経平均   米ドル／円   半導体");
  lcd.setCursor(64,124);
  lcd.printf("Width %d  Height %d  PSRAM %u MiB  Flash %u MiB",
             (int)lcd.width(),(int)lcd.height(),(unsigned)(ESP.getPsramSize()>>20),
             (unsigned)(ESP.getFlashChipSize()>>20));
  for(int y : {32, (int)lcd.height()-33})
    for(int x : {32, (int)lcd.width()-33})lcd.drawCircle(x,y,24,TFT_CYAN);
  hasKeyboard=setupKeyboard();
  lcd.setCursor(64,180);
  lcd.printf("A164 %s   %s",hasKeyboard?"READY":(TAB5_PROBE_KBD?"ABSENT":"DISABLED"),
             (lcd.width()==1280 && lcd.height()==720)?"LANDSCAPE OK":"CHECK SIZE");
  WiFi.setPins(GPIO_NUM_12,GPIO_NUM_13,GPIO_NUM_11,GPIO_NUM_10,GPIO_NUM_9,GPIO_NUM_8,GPIO_NUM_15);
  WiFi.persistent(false);
  sta=WiFi.mode(WIFI_STA);
  lcd.setCursor(64,380);
  lcd.print("四隅にタッチ / Wi-Fi は USB から任意でテスト");
}
void loop(){
  M5.update();
  auto &lcd=M5.Display;
  auto t=M5.Touch.getDetail();
  if(t.isPressed() && (markX!=t.x || markY!=t.y)){
    markX=t.x;markY=t.y;
    lcd.fillCircle(markX,markY,5,TFT_GREEN);
    lcd.fillRect(64,460,900,46,TFT_BLACK);
    lcd.setCursor(64,460);lcd.printf("Touch x=%d   y=%d",markX,markY);
  }
#if TAB5_PROBE_KBD
  if(hasKeyboard){
    Units.update();
    for(int i=0;i<16 && !keyboard.empty();i++){
      const auto ev=keyboard.oldest(); keyboard.discard();
      if(ev.type==m5::unit::tab5_keyboard::EventType::Hid && ev.hid.keycode){
        ++eventsSeen;
        lcd.fillRect(64,530,900,46,TFT_BLACK);
        lcd.setCursor(64,530);lcd.printf("A164 events=%u HID=%02x",(unsigned)eventsSeen,(unsigned)ev.hid.keycode);
      }
    }
  }
#endif
  pollSerial();
  if(uint32_t(millis()-lastStatus)>=1000){
    lastStatus=millis();
    const bool ok=sta && attempted && WiFi.status()==WL_CONNECTED && (uint32_t)WiFi.localIP()!=0;
    const char *s=!sta?"STA_FAIL":(!attempted?"STA_READY":(ok?"DHCP_OK":
                 (uint32_t(millis()-joinedAt)>30000?"JOIN_TIMEOUT":"JOINING")));
    lcd.fillRect(64,255,1110,55,TFT_BLACK);
    lcd.setCursor(64,255);lcd.printf("Wi-Fi %s   Heap %u   Up %us",s,(unsigned)ESP.getFreeHeap(),(unsigned)(lastStatus/1000));
    Serial.printf("PROBE %s lcd=%dx%d kbd=%d\n",s,(int)lcd.width(),(int)lcd.height(),int(hasKeyboard));
  }
  delay(12);
}
