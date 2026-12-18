#include "../firmware/shared/NetworkRecovery.hpp"

#include <cassert>

int main() {
  tab5::NetworkRecovery recovery;
  assert(!recovery.canWatchOperation());
  for (int i = 0; i < 6; ++i)
    assert(!recovery.transportFailed());  // A device that cannot connect at boot keeps retrying.

  recovery.boardReceived();
  assert(recovery.canWatchOperation());
  assert(!tab5::NetworkRecovery::operationStalled(0, 60000));
  assert(!tab5::NetworkRecovery::operationStalled(1000, 45999));
  assert(tab5::NetworkRecovery::operationStalled(1000, 46000));
  assert(tab5::NetworkRecovery::operationStalled(0xfffffff0u, 44984));
  assert(!recovery.transportFailed());
  assert(!recovery.transportFailed());
  recovery.otherResult();
  assert(!recovery.transportFailed());
  assert(!recovery.transportFailed());
  assert(recovery.transportFailed());

  for (int i = 0; i < 6; ++i)
    assert(!recovery.transportFailed());  // One disruptive recovery per outage.

  recovery.boardReceived();
  assert(!recovery.transportFailed());
  assert(!recovery.transportFailed());
  assert(recovery.transportFailed());
}
