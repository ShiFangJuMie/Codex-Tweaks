#!/bin/zsh

exec "$(cd "$(dirname "$0")" && pwd -P)/scripts/macos-service-command.sh" uninstall
