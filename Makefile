PYTHON ?= python3
GO ?= go
NPM ?= npm

.PHONY: check-kit server test integration legacy-compare setup-fw test-config prepare-fw probe probe-a164 fw fw-a164 verify release

check-kit:
	$(PYTHON) tools/check.py

server:
	cd server && $(NPM) run build

test:
	cd server && $(NPM) run typecheck && $(NPM) test
	$(MAKE) check-kit

integration: prepare-fw
	$(PYTHON) tools/integration.py

legacy-compare:
	mkdir -p build
	cd server && $(GO) build -trimpath -o ../build/marketd ./cmd/marketd
	$(PYTHON) tools/integration_legacy.py

setup-fw:
	$(PYTHON) tools/arduino.py setup --locked --keyboard

test-config:
	mkdir -p build
	$(CXX) -std=c++17 -Wall -Wextra -Werror -Itests/support \
		-isystem .board/user/libraries/ArduinoJson/src tests/config_store.cpp -o build/test-config
	build/test-config

prepare-fw:
	$(PYTHON) tools/prepare_fw.py

probe:
	$(PYTHON) tools/arduino.py build --locked

probe-a164:
	$(PYTHON) tools/arduino.py build --locked --keyboard

fw: prepare-fw
	$(PYTHON) tools/arduino.py build --locked --sketch firmware/MirubaTab5

fw-a164: prepare-fw
	$(PYTHON) tools/arduino.py build --locked --sketch firmware/MirubaTab5 --keyboard

verify: server test integration test-config probe probe-a164 fw fw-a164

release: verify
	$(PYTHON) tools/release.py
