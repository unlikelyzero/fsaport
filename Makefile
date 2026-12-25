# `make` lists the targets. AGENTS.md says more.
#
# First, once: make disc ISO=/path/to/your/disc.iso
# Other settings go on the command line (make serve PORT=8800) or in local.mk, which
# git ignores, one per line: PORT = 8800

-include local.mk

SHELL := /bin/bash
EMSDK ?= ../fsadecomp/tools/emsdk
BUILD ?= build/web
PORT ?= 8790
# disc.iso: the link `make disc` makes. ISO=/other.iso on a command stands in for it once.
ISO ?= $(or $(FSA_ISO),$(if $(wildcard disc.iso),$(CURDIR)/disc.iso))
TEST_DEPS := tests/playwright/node_modules/.package-lock.json
JOBS ?= $(shell getconf _NPROCESSORS_ONLN)

EM := . "$(EMSDK)/emsdk_env.sh" >/dev/null 2>&1 || { echo "no emscripten in $(EMSDK): make EMSDK=/path/to/emsdk"; exit 1; };
UV := $(shell command -v uv)
# With OpenTelemetry's Python kit, kept apart from this computer's Python; without uv only the page records.
OTEL_PYTHON := $(if $(UV),uv run -q --no-project --with-requirements tools/otel-requirements.txt )python3
SERVE = tools/serve.py --port $(PORT) --dir $(BUILD) $(if $(ISO),--iso "$(ISO)") $(if $(PHONES),--phones)
COMPOSE := docker compose -f tools/grafana/compose.yaml
OPEN = @echo "game: http://127.0.0.1:$(PORT)/$(if $(ISO),?iso=local.iso)"

.DEFAULT_GOAL := help
.PHONY: help disc all game telemetry serve perf record record-cpp grafana grafana-stop test test-gamepad test-record need-iso check-iso need-port symbol compile assets clean

help: ## list the targets
	@grep -hE '^[a-z%-]+:.*## ' $(firstword $(filter %Makefile,$(MAKEFILE_LIST))) | awk -F ':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'

disc: ## once: remember where your disc image is: make disc ISO=/path/to/disc.iso
ifeq ($(origin ISO),command line)
	@f="$$ISO"; f="$${f/#\~/$$HOME}"; \
	test -f "$$f" || { echo "no file at $$f"; exit 1; }; \
	if [ "$$f" -ef disc.iso ]; then :; \
	elif [ -e disc.iso ] && [ ! -L disc.iso ]; then echo "disc.iso here is a file, not a link: move it away first"; exit 1; \
	else ln -sfn "$$(cd "$$(dirname "$$f")" && pwd)/$$(basename "$$f")" disc.iso; fi
endif
	@if [ -e disc.iso ]; then echo "disc: $$(readlink disc.iso || echo disc.iso)"; \
	else echo "no disc yet: make disc ISO=/path/to/disc.iso"; exit 1; fi

#---- building: running these again builds only what changed ------------------------
all: game telemetry $(TEST_DEPS) ## build everything, start nothing

game: $(BUILD)/build.ninja ## build the game into BUILD (build/web)
	$(EM) ninja -C $(BUILD) fsa

$(BUILD)/build.ninja:
	$(EM) emcmake cmake -S . -B $(BUILD) -G Ninja -DCMAKE_BUILD_TYPE=Release $(CMAKE_FLAGS)

telemetry: $(BUILD)/build.ninja ## bundle the page's telemetry (needs npm)
	$(EM) ninja -C $(BUILD) otel

#---- playing -------------------------------------------------------------------
need-port:
	@! nc -z 127.0.0.1 $(PORT) 2>/dev/null || { echo "port $(PORT) is taken, perhaps by this server already: use PORT=..."; exit 1; }

# A disc is optional here (the page takes a dropped one), but a wrong path is not.
check-iso:
	@if [ -f "$(ISO)" ]; then :; \
	elif [ "$(ISO)" = "$(CURDIR)/disc.iso" ]; then echo "your disc is no longer at $$(readlink disc.iso): make disc ISO=/its/new/path"; exit 1; \
	elif [ -n "$(ISO)" ]; then echo "no disc image at $(ISO)"; exit 1; \
	else echo "no disc set: drop it on the page, or first make disc ISO=/path/to/disc.iso"; fi

serve: need-port check-iso game ## build the game, then serve it (PORT=8790, PHONES=1)
	$(OPEN)
	python3 $(SERVE)

symbol: ## the source line of a stack's offset: make symbol AT=0x3cb690
	@test -n "$(AT)" || { echo "which offset? make symbol AT=0x3cb690"; exit 1; }
	@$(EM) cd $(BUILD) && emsymbolizer fsa.wasm $(AT)

# docs/OBSERVABILITY.md
record: need-port check-iso game telemetry grafana ## like serve, and record every game played in Grafana
	$(OPEN)
	$(OTEL_PYTHON) $(SERVE) --otel

record-cpp: ## record with the C++ trial build, in build/otel-cpp
	$(MAKE) record BUILD=build/otel-cpp CMAKE_FLAGS=-DFSA_OTEL_CPP=ON

grafana: ## start Grafana on http://127.0.0.1:3000/d/fsaport (needs Docker)
	$(COMPOSE) up -d
	@for i in {1..60}; do curl -sf -m 2 http://127.0.0.1:3000/api/health >/dev/null && exit; sleep 1; done; \
	  echo "Grafana did not start: $(COMPOSE) logs"; exit 1

grafana-stop: ## stop Grafana; recordings are kept
	$(COMPOSE) down

#---- tests (tests/playwright/README.md) ------------------------------------------
PLAYWRIGHT = cd tests/playwright && FSA_DIR=$(BUILD) FSA_ISO="$(ISO)" npx playwright test

# npm writes this file last, so an install that was cut short runs again.
$(TEST_DEPS): tests/playwright/package-lock.json
	cd tests/playwright && npm ci
	@touch $@

test: all ## the tests that need no disc
	python3 tools/phones_test.py
	$(PLAYWRIGHT) bot.spec.mjs coop.spec.mjs otel.spec.mjs --grep-invert "recording costs|arrives in Grafana"

test-gamepad: $(TEST_DEPS) ## the controllers alone, on any system: no build, no disc
	node tools/pads_test.mjs
	cd tests/playwright && npx playwright test -c gamepad.config.mjs

need-iso: check-iso
	@test -n "$(ISO)" || { echo "these tests play the game, so they need it"; exit 1; }

test-record: need-iso all grafana ## with a disc: plays the real game and checks that Grafana got it
	$(PLAYWRIGHT) --project=parts otel.spec.mjs -g "arrives in Grafana"

perf: need-iso all ## with a disc: how long each stage's frames take, and in which functions (T="0-1 3-0" for some, PLAYERS=4 for four)
	cd tests/playwright && FSA_DIR=$(BUILD) FSA_ISO="$(ISO)" node perf.mjs $(T)

test-%: need-iso all ## with a disc: test-fast, test-legit, test-phone or test-parts (T="name" for one)
	@mkdir -p $(BUILD)/scripts && cp tools/harness_scripts/*.json $(BUILD)/scripts/
	$(PLAYWRIGHT) --project=$* $(if $(T),-g "$(T)")

#---- compile check only: every unit to build/obj, no link --------------------------
compile: assets ## compile check of every unit, without linking
	$(EM) python3 tools/compile_check.py -j $(JOBS)
	$(EM) python3 tools/undef_report.py > build/undefined.txt
	@head -1 build/undefined.txt

assets: build/generated/globals.c

# The storage of the game's global data that no unit defines (no game bytes:
# the game fills it from the player's main.dol at startup).
build/generated/globals.c: tools/gen_globals.py tools/globals_layout.json
	python3 tools/gen_globals.py emit build/generated

# Everything in build/, also what git does not have: recordings, routes and notes.
clean:
	rm -rf build
