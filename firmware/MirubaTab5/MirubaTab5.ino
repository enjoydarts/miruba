#include "src/App.hpp"

static miruba::App app;

void setup() {
  app.begin();
}

void loop() {
  app.tick(millis());
  delay(12);
}
