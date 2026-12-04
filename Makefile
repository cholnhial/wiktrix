# Wiktrix — local workflows. Run `make help` for a list.
SHELL := /bin/bash
MVN   := ./mvnw

.DEFAULT_GOAL := help
.PHONY: help run test native run-native stream og clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[32m%-12s\033[0m %s\n",$$1,$$2}'

run: ## Run the app on the JVM → http://localhost:8080
	$(MVN) -q spring-boot:run

test: ## Run all tests
	$(MVN) verify

native: ## Compile the GraalVM native binary → target/wiktrix (needs GraalVM ≥ 25.0.2)
	$(MVN) -Pnative clean native:compile -DskipTests

run-native: ## Run the native binary → http://localhost:8080
	./target/wiktrix

stream: ## Print live edits from a running app (WIKI=enwiki)
	curl -N "http://localhost:$${PORT:-8080}/edits?wiki=$${WIKI:-enwiki}"

og: ## Regenerate the link-preview image → src/main/resources/static/og.png
	google-chrome --headless --disable-gpu --hide-scrollbars --allow-file-access-from-files \
	  --virtual-time-budget=3000 --window-size=1200,630 \
	  --screenshot=$(CURDIR)/src/main/resources/static/og.png "file://$(CURDIR)/scripts/og-image.html"

clean: ## Remove build output
	$(MVN) -q clean
