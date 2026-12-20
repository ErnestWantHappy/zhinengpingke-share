#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" != '--apply' ]]; then echo '审核计划：仅恢复本项目previous-release符号链接并重启teaching-review。数据库回滚必须使用已验证备份另行审核，不自动删表。'; exit 0; fi
[[ "${PROJECT_DEPLOYMENT_APPROVED:-}" == yes ]] || exit 1
previous="$(cat /opt/teaching-review/previous-release)"
[[ "$previous" == /opt/teaching-review/releases/* && -f "$previous/apps/api/dist/main.js" ]] || exit 1
ln -sfn "$previous" /opt/teaching-review/current
systemctl restart teaching-review.service
curl --fail --max-time 10 http://127.0.0.1:3100/api/health
