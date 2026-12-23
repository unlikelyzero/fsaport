# `make` lists the targets. AGENTS.md says more.
#
# Settings go on the command line (make serve PORT=8800) or in local.mk, which git
# ignores, one per line:
#     ISO = /path/to/your disc.iso

-include local.mk

SHELL := /bin/bash
EMSDK ?= ../fsadecomp/tools/emsdk
BUILD ?= build/web
PORT ?= 8790
ISO ?= $(FSA_ISO)
JOBS ?= $(shell getconf _NPROCESSORS_ONLN)

EM := . "$(EMSDK)/emsdk_env.sh" >/dev/null 2>&1 &&
SERVE = python3 tools/serve.py --port $(PORT) --dir $(BUILD) $(if $(ISO),--iso "$(ISO)") $(if $(PHONES),--phones)
COMPOSE := docker compose -f tools/grafana/compose.yaml
OPEN = @echo "game: http://127.0.0.1:$(PORT)/$(if $(ISO),?iso=local.iso)"

.DEFAULT_GOAL := help
.PHONY: help build serve otel record grafana grafana-stop test need-iso symbol compile assets clean

help: ## list the targets
	@grep -hE '^[a-z%-]+:.*## ' $(firstword $(filter %Makefile,$(MAKEFILE_LIST))) | awk -F ':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'

#---- the game ----------------------------------------------------------------
build: $(BUILD)/build.ninja ## build the game into BUILD (build/web)
	$(EM) ninja -C $(BUILD) fsa

$(BUILD)/build.ninja:
	$(EM) emcmake cmake -S . -B $(BUILD) -G Ninja -DCMAKE_BUILD_TYPE=Release $(CMAKE_FLAGS)

serve: build ## build, then serve the game (ISO=disc, PORT=8790, PHONES=1)
	$(OPEN)
	$(SERVE)

symbol: ## the source line of a stack's offset: make symbol AT=0x3cb690
	@test -n "$(AT)" || { echo "which offset? make symbol AT=0x3cb690"; exit 1; }
	@$(EM) cd $(BUILD) && emsymbolizer fsa.wasm $(AT)

#---- telemetry (docs/OBSERVABILITY.md) -----------------------------------------
otel: $(BUILD)/build.ninja ## bundle the page's telemetry (needs npm)
	$(EM) ninja -C $(BUILD) otel

record: build otel grafana ## like serve, and record every game played in Grafana
	$(OPEN)
	$(SERVE) --otel

grafana: ## start Grafana on http://127.0.0.1:3000/d/fsaport (needs Docker)
	$(COMPOSE) up -d
	@for i in {1..60}; do curl -sf -m 2 http://127.0.0.1:3000/api/health >/dev/null && exit; sleep 1; done; \
	  echo "Grafana did not start: $(COMPOSE) logs"; exit 1

grafana-stop: ## stop Grafana; recordings are kept
	$(COMPOSE) down

#---- tests (tests/playwright/README.md) ------------------------------------------
PLAYWRIGHT = cd tests/playwright && FSA_DIR=$(BUILD) FSA_ISO="$(ISO)" npx playwright test

tests/playwright/node_modules: tests/playwright/package-lock.json
	cd tests/playwright && npm ci
	@touch $@

test: build otel tests/playwright/node_modules ## the tests that need no disc
	python3 tools/phones_test.py
	$(PLAYWRIGHT) bot.spec.mjs coop.spec.mjs otel.spec.mjs --grep-invert "recording costs"

need-iso:
	@test -f "$(ISO)" || { echo "needs your disc image: ISO=/path/to/disc.iso, or set it in local.mk"; exit 1; }

test-%: need-iso build otel tests/playwright/node_modules ## with a disc: test-fast, test-legit or test-parts (T="name" for one)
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
