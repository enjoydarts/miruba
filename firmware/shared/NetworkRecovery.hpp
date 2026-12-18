#pragma once

#include <stdint.h>

namespace tab5 {

class NetworkRecovery {
  bool receivedBoard_ = false;
  bool reconnectAllowed_ = false;
  unsigned transportFailures_ = 0;

 public:
  void boardReceived() {
    receivedBoard_ = true;
    reconnectAllowed_ = true;
    otherResult();
  }

  void otherResult() { transportFailures_ = 0; }

  bool canWatchOperation() const { return receivedBoard_; }

  static bool operationStalled(uint32_t started, uint32_t now) {
    return started && static_cast<int32_t>(now - started) >= 45000;
  }

  bool transportFailed() {
    if (!reconnectAllowed_ || ++transportFailures_ < 3)
      return false;
    reconnectAllowed_ = false;
    return true;
  }
};

}  // namespace tab5
