# 002：文档解析隔离与依赖调整

2026-10-17，真实合成DOCX/PDF解析测试发现Windows原生PDF依赖在Worker线程中导致进程异常退出。改为独立Node子进程（12秒超时、128MB V8上限），解析失败不会使API主进程崩溃；上传并发最多2个，DOCX解压声明50MB/2000项上限，只读取正文，输出文字20万字符上限。

官方npm审计发现mammoth命令行依赖链argparse/sprintf-js包含3项中危告警，npm建议的修复为大幅降级，不能据此破坏DOCX支持。系统只需要提取正文，不需要HTML转换，改为fflate筛选解压word/document.xml + saxes流式XML解析，禁用DTD、保留段落/换行/制表符，跳过修订删除文字。保留真实DOCX/PDF上传解析回归测试。依据维护者文档：https://github.com/101arrowz/fflate 、https://github.com/lddubeau/saxes 。

解析范围为正文文字（含表格单元格内段落），不声称OCR、批注或复杂浮动图形中的文字已被识别；资料页展示提取结果，供用户校对。原始文件同时保留，不以提取结果替代源文件。
