# 实际架构与边界

Vue 3 / TypeScript / Vite 响应式 H5 → 同源 /api → NestJS 模块化单体 → Repository → 独立 MySQL。本地没有获授权的独立数据库凭据时，显式使用 Node SQLite 适配器；这不等于 MySQL 已验收，不连接本机已有业务数据库。

录音每 5 秒追加 IndexedDB，按会话和序号幂等上传私有目录；连续 MediaRecorder 分片不视作可独立解码文件，结束后按顺序合并成完整容器。只有服务器确认摘要后标记上传成功，本地保留直到用户确认清除。ASR/LLM 由后台适配器调用，缺凭证任务标记 blocked。

数据实体采用独立关系表，每表 id、owner、created、body(JSON)，复合索引 owner/created；业务版本快照保存在 body。所有业务查询先按 owner 过滤；管理员统计不暴露原始文稿。服务单进程串行写入队列，任务持久化、启动恢复、乐观版本检查。首批 5—10 人使用，横向扩展前须迁移任务锁。

```mermaid
erDiagram
 USERS ||--o{ LESSONS : owns
 TEACHERS ||--o{ LESSONS : taught
 LESSONS ||--o{ FILES : contains
 LESSONS ||--o{ TASKS : starts
 LESSONS ||--o{ REPORTS : archives
 TEMPLATES ||--o{ REPORTS : snapshots
 REPORTS ||--o{ REVISIONS : audited
 USERS ||--o{ AUDITS : operates
```

```mermaid
sequenceDiagram
 participant V as Vue
 participant N as NestJS
 participant D as 业务库
 participant A as LLM
 V->>N: 创建分析任务+幂等键+外传授权
 N->>D: 预占额度、存输入快照
 N-->>V: 任务ID
 N->>A: 最小必要资料
 A-->>N: JSON评分与原文引用
 N->>N: 校验维度、权重与证据
 N->>D: 事务保存正式报告和用量
 V->>N: 查询任务/正式报告
 Note over N: 不自动同步IMA
```

接口：HttpOnly SameSite=Strict cookie 会话；所有写请求校验同源 Origin；输入 zod 严格校验；401/403/404/409/422/429/503 对应身份、权限、资源、冲突、参数、限额、外部阻塞；GET /api/bootstrap 提供当前用户可见数据；POST /api/lessons、/files、/tasks；PUT /api/lessons/:id/transcript；GET /api/files/:id/content 支持私有下载；/api/admin/* 仅管理员。

## 最终实现补充

任务为单进程两路工作器，领取状态与额度在串行数据库事务中提交。进程锁防止同一数据目录重复启动。ASR文件路径支持本地PCM WAV按样本切分、远端ID/部分结果持久化和偏移合并；压缩音频先经配置的完整FFmpeg转换，不假设内网URL公网可读。腾讯与模型真实调用尚未验收。

文档正文解析运行于限时限V8堆的子进程，避免Windows原生PDF依赖在线程崩溃影响API；DOCX用fflate+saxes只读取正文，禁止DTD，压缩体积与条目受限。上传最多两路。

模板维度与权重快照、逐字稿版本及明确音频ID进入报告；时间证据仅在有可信时间码且关联音频时可定位。人工修订可改评语、维度分数/理由/引用和亮点/问题/建议，重新校验引用和重算总分；原AI版本、修订原因/修改前后/修改者保留。建议内容改动会重置对应旧落实状态并保留历史快照。

共享资源只允许脱敏教案/优秀课例，经管理员审批后按同学科可见，本人可撤销；不公开原始录音、逐字稿或所属课堂。未来合法IMA授权Token由CredentialVault使用AES-256-GCM和用户/供应商AAD保管，当前官方授权阻塞，不创建或存储假Token。

保留策略先记录备份和批准、撤销访问；离线物理清理必须回读独立备份并校验摘要，只清理已明确批准且满90天的录音及关联分片，留审计。正式报告不随音频清理。MySQL适配器和迁移尚待专属空库验证；当前是本地SQLite适配器实测，不宣称MySQL已通过。
