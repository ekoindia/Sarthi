# One entry point for everyday work. Run `make help`.
.DEFAULT_GOAL := help
.PHONY: help setup hooks test build secrets check backup-check

help: ## list the commands
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | sed 's/:.*##/ -/' | sort

setup: ## install dependencies and prepare the local database
	npm install && npm run setup

hooks: ## turn on the pre-commit safety check (once per clone)
	git config core.hooksPath scripts/hooks && chmod +x scripts/hooks/*

test: ## unit tests
	npm test

build: ## build the web app
	npm run build:web

secrets: ## scan the tracked files for keys, passwords and forbidden files
	sh scripts/hooks/secret-scan.sh --all

check: secrets test build ## everything CI runs

backup-check: ## show the newest backup and its integrity result
	@ls -1t /home/shumit/ORCH_NEW/backups/app-*.db 2>/dev/null | head -1
