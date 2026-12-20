#!/usr/bin/env bash
set -euo pipefail
# 默认仅输出审核计划；执行须已有独立项目专项授权，不用于修改已有学业平台。
if [[ "${1:-}" != "--apply" ]]; then
  echo '审核计划：独立 /opt/teaching-review/releases/<版本>、专属服务账号、专属数据库和 /var/lib/teaching-review。'
  echo '先只读评估服务器资源、端口与HTTPS；完成独立MySQL、真机和外部接口验收后，申请专项部署授权。'
  echo '本脚本不修改Nginx、防火墙、数据库或既有服务。授权后传 --apply <预先审核的发布目录>。'
  exit 0
fi
[[ "${PROJECT_DEPLOYMENT_APPROVED:-}" == 'yes' ]] || { echo '缺少专项授权标识'; exit 1; }
release="$(realpath -e "${2:?请指定已构建发布目录}")"
[[ "$release" == /opt/teaching-review/releases/* ]] || { echo '只能切换独立项目发布目录'; exit 1; }
[[ -f "$release/apps/api/dist/main.js" && -f "$release/apps/web/dist/index.html" ]] || exit 1
[[ -f /etc/teaching-review/review.env ]] || { echo '请先由管理员审核并建立独立环境文件'; exit 1; }
previous="$(readlink -f /opt/teaching-review/current || true)"
printf '%s\n' "$previous" > /opt/teaching-review/previous-release
ln -sfn "$release" /opt/teaching-review/current
systemctl restart teaching-review.service
curl --fail --max-time 10 http://127.0.0.1:3100/api/health
echo 'API健康检查完成；Nginx、证书与防火墙仍须管理员按授权范围审核，不自动修改。'
