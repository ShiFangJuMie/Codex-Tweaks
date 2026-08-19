#!/bin/zsh

set -u

SERVICE_ACTION="${1:-}"
PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
MAIN_SCRIPT="$PROJECT_ROOT/src/host/main.ts"
STATUS_ATTEMPTS="${CODEX_TWEAKS_STATUS_ATTEMPTS:-30}"
STATUS_DELAY_SECONDS="${CODEX_TWEAKS_STATUS_DELAY_SECONDS:-1}"

case "$SERVICE_ACTION" in
  install|start|stop|restart|status|uninstall) ;;
  *)
    print -u2 -- "未知后台服务操作：$SERVICE_ACTION"
    exit 2
    ;;
esac

if ! command -v node >/dev/null 2>&1; then
  print -u2 -- "没有找到 Node.js。请先安装 Node.js 22.18 或更高版本。"
  SERVICE_EXIT_CODE=1
else
  node "$MAIN_SCRIPT" service "$SERVICE_ACTION"
  SERVICE_EXIT_CODE=$?
fi

if [[ $SERVICE_EXIT_CODE -eq 0 && "$SERVICE_ACTION" != "stop" && "$SERVICE_ACTION" != "uninstall" ]]; then
  print -- ""
  if [[ "$SERVICE_ACTION" == "status" ]]; then
    node "$MAIN_SCRIPT" status
    SERVICE_EXIT_CODE=$?
  else
    print -- "正在等待 Codex Tweaks 就绪…"
    STATUS_OUTPUT=""
    STATUS_EXIT_CODE=1
    STATUS_ATTEMPT=1
    while (( STATUS_ATTEMPT <= STATUS_ATTEMPTS )); do
      STATUS_OUTPUT="$(node "$MAIN_SCRIPT" status 2>&1)"
      STATUS_EXIT_CODE=$?
      if [[ $STATUS_EXIT_CODE -eq 0 ]]; then
        break
      fi
      if (( STATUS_ATTEMPT < STATUS_ATTEMPTS )); then
        sleep "$STATUS_DELAY_SECONDS"
      fi
      STATUS_ATTEMPT=$((STATUS_ATTEMPT + 1))
    done
    print -- "$STATUS_OUTPUT"
    SERVICE_EXIT_CODE=$STATUS_EXIT_CODE
    if [[ $SERVICE_EXIT_CODE -ne 0 ]]; then
      print -u2 -- "后台服务已载入，但 Codex Tweaks 未在等待时间内就绪。"
    fi
  fi
fi

print -- ""
if [[ $SERVICE_EXIT_CODE -eq 0 ]]; then
  print -- "操作完成。"
else
  print -u2 -- "操作失败，请保留上面的错误信息。"
fi

if [[ -t 0 ]]; then
  read -r "?按回车键关闭窗口…"
fi

exit $SERVICE_EXIT_CODE
