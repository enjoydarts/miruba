#include "src/App.hpp"

// USB provisioning and rendering share the Arduino loop task.
SET_LOOP_TASK_STACK_SIZE(16 * 1024)

static miruba::App app;

void setup() {
  app.begin();
}

void loop() {
  app.tick(millis());
  delay(12);
}
