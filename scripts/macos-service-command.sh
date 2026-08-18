#!/bin/zsh

set -u

SERVICE_ACTION="${1:-}"
PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
MAIN_SCRIPT="$PROJECT_ROOT/src/host/main.ts"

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
  node "$MAIN_SCRIPT" status || true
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
