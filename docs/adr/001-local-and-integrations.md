# 001：隔离本地与真实集成（2026-10-17）

沿用冻结技术栈，不操作生产服务器。本机发现 MySQL80 服务，但没有独立项目凭据，不尝试猜密码、不修改该服务。SQLite 仅用于隔离本地开发与自动测试，MySQL 适配器及独立建库 SQL 另行验证。

腾讯官方接口文档：https://cloud.tencent.cn/document/product/1093/37823 ，本地直传≤5MB、URL≤1GB/5小时，支持轮询、结果保留24小时。实时协议：https://intl.cloud.tencent.com/zh/document/api/1118/53937 ，16k/8k、单声道16bit、推荐40ms实时节奏，间隔超过6秒可能断流。MediaRecorder 的 webm/mp4 分片不可直接当作腾讯原始 opus/pcm，须通过实际转码链验证。实现中不误报浏览器转写可用。

IMA 官网及入口 https://ima.qq.com/agent-interface 已检查；页面内容受脚本加载限制，无法据此确认第三方微信OAuth、回跳、refresh token或个人资料读写权限。搜索发现公开API线索，但不据非官方代码认定授权范围。保留合法适配器接口，未获得腾讯确认前禁用实际绑定、上传；不要求普通用户填Key。
