#!/usr/bin/env bash
set -euo pipefail
# 使用专属低权限账号的defaults-extra-file；不在命令行输出密码。
[[ "${PROJECT_BACKUP_APPROVED:-}" == yes ]] || { echo '仅审核，未备份。执行需授权与独立只读备份账号。'; exit 0; }
[[ -r /etc/teaching-review/mysql-backup.cnf ]] || exit 1
destination="${1:?请指定独立备份目标目录}"
mkdir -p "$destination"
chmod 700 "$destination"
mysqldump --defaults-extra-file=/etc/teaching-review/mysql-backup.cnf --single-transaction --no-tablespaces teaching_review > "$destination/teaching_review.sql"
# 文件与库共同恢复前须停写获得同一业务时点；不要把在线拷贝误称完整备份。
tar -C /var/lib/teaching-review -czf "$destination/private-files.tar.gz" files chunks
sha256sum "$destination/teaching_review.sql" "$destination/private-files.tar.gz" > "$destination/SHA256SUMS"
echo '备份文件生成；请在独立恢复环境核验可用性，勿覆盖生产库。'
