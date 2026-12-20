> 本文件是通用部署审核模板，默认不执行任何服务器操作。生产部署、Nginx/数据库/防火墙变更必须由管理员按本单位授权流程单独审批。

# 隔离部署审核包（未在生产服务器执行）

候选Linux Node.js≥22.19、MySQL8、Nginx HTTPS/WSS、systemd。首批5—10人；不需要Redis、微服务或Kubernetes。服务器只读检查、正式部署及任何现有配置更改均需用户专项授权。

1. 授权后只读检查CPU/内存/磁盘余量、3100端口、Nginx站点、独立域名/证书、手机HTTPS访问、ASR/LLM出网；不可重启共用服务。保留检查结果。
2. 管理员建立专属Linux账号、独立MySQL `teaching_review` 与仅该库权限账号、`/var/lib/teaching-review` 私有目录（0700）及 `/etc/teaching-review/review.env`（0600）。环境文件参照.env.example，设置绝对DATA_DIR、DATABASE_URL、APP_ORIGINS为真实HTTPS域名、COOKIE_SECURE=true、独立随机密码。没有批准前EXTERNAL_CALLS_ENABLED=false。
3. 本地`npm ci && npm run check && npm run test:e2e`，制作包含workspace、package-lock与dist的发布包，服务器在独立release目录执行`npm ci --omit=dev`。不复制测试数据、.env、UI参考与node_modules平台二进制。
4. 审核deploy/migrations/001-initial.sql；仅针对独立项目空库执行，初版是增量建表且不删任何表。正式库启动前建议DB账号无DDL权限，迁移由单独账号执行。当前自动建表在缺权限时会失败，部署前需切换MIGRATIONS_MANAGED=true。
5. 审核systemd模板和独立站点模板；保存到新文件，先`nginx -t`，只有授权后才安装/启用本项目服务和reload Nginx。不要替换既有学业平台server块。
6. `bash deploy/install-release.sh`默认只输出计划；专项授权后方可带`--apply`。脚本仅切换本项目release和服务，不执行Nginx、防火墙、数据库操作。
7. 验证健康、登录/改密、权限、文件Range、WSS、iPhone/安卓亮屏40分钟、外部ASR/AI与IMA准入。未通过不可宣布V1.0整体验收。

备份：本地 `node scripts/backup-local.mjs .data .backups/<唯一编号>`；推荐先停写，数据库使用SQLite一致性备份API。`node scripts/restore-local.mjs .backups/<编号> .data-restore-drill-<编号>`核验摘要、SQLite integrity_check并恢复到新目录，绝不覆盖原数据。备份目录包含个人资料，须限制访问并按制度加密离线保存。

MySQL使用专属只读备份账号、single-transaction导出及私有文件快照；先停写获得数据库与文件一致时点，定期在独立`teaching_review_test`恢复。禁止将恢复命令指向既有平台库。正式报告和审计长期保留；音频满90天仅候选，须提前告知与非唯一副本核验。当前撤销访问不等于磁盘物理释放，离线清理脚本另行逐项确认。

本地物理清理：先在管理员页记录核验、二次确认撤销访问，再停写并执行`node scripts/purge-audio.mjs .data`只读审核。传入独立备份清单`node scripts/purge-audio.mjs .data .backups/<编号>/manifest.json --apply`才物理清理；逐文件回读真实备份、比对SHA256，同时核验源文件摘要，清理原文件及同会话服务器分片并写审计。未满90天、未明确批准、唯一副本、无备份清单均不得清理。本脚本只允许当前项目内部的本地SQLite目录，不操作生产服务器或MySQL。

回滚：保留前一发布目录、独立库备份、私有文件及SHA256清单。deploy/rollback.sh默认只打印计划，获专项授权才执行本项目链接与服务回滚。初版迁移无降级删表脚本；数据库恢复必须在新独立库演练后再审批，避免以回滚为名误删报告。
# 2026-10-17：录音转码与ASR时限补充

- `FFMPEG_PATH` 指向完整音频版 FFmpeg 的可执行文件，建议绝对路径。Windows 可将便携包放在项目 `.data/tools/ffmpeg/` 下；该目录不进入 Git，不修改系统 PATH。迁移或清理数据目录前须保留工具或重新安装。
- 启动时检测 AAC、Opus 解码及 PCM 编解码能力；`/api/health.audioTranscoder` 和管理页“录音转码状态”显示结果。修改路径后重启 API。自检只代表编解码能力，不代表腾讯连通或真机录音验收。
- `ASR_SUBMIT_TIMEOUT_MS` 默认 `180000`，用于包含音频上传的 `CreateRecTask`；`ASR_QUERY_TIMEOUT_MS` 默认 `30000`，用于查询。未设置或空值使用默认值，非法值会在发送请求前拒绝。
- 本次尚未实现提交响应丢失后的“结果未知”恢复。延长时限不能保证所有弱网上传成功，也不要据此自动重提，以免重复计费。
- 真实本地转码验证：先运行 `npm run build`，在已设置 `FFMPEG_PATH` 的环境运行 `node scripts/verify-audio-transcoder.mjs`。脚本生成各三分钟的 webm/Opus 与 m4a/AAC 合成音调，通过项目 `prepareAudio` 验证转码与切分，不调用云服务；样本保留在输出的临时目录。
- 本机采用 [Gyan Windows构建](https://www.gyan.dev/ffmpeg/builds/) 的9.0.2 essentials便携包，具备所需AAC/Opus/PCM能力，已核对发布者SHA-256并实测。配置在本地 `.env`，不进入Git；从项目根目录复测可运行 `node --env-file=.env scripts/verify-audio-transcoder.mjs`。
