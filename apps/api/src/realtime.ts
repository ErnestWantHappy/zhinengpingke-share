import { WebSocket, WebSocketServer } from "ws";
import type { Server } from "node:http";
import { z } from "zod";
import { audit, digest, fail, id, now, own, parse, row } from "./domain.js";
import { realtimeUrl } from "./tencent.js";
import type { ReviewService } from "./service.js";

export function installRealtime(server: Server, service: ReviewService) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on("upgrade", (req, socket, head) => {
    void (async () => {
      try {
        const url = new URL(req.url || "", "http://localhost");
        if (!url.pathname.startsWith("/api/asr/live/")) {
          socket.destroy();
          return;
        }
        const origins = (
          process.env.APP_ORIGINS ||
          "http://127.0.0.1:5173,http://localhost:5173"
        ).split(",");
        if (!req.headers.origin || !origins.includes(req.headers.origin))
          fail(403, "不受信任来源");
        const cookie = req.headers.cookie
          ?.split(";")
          .map((c) => c.trim())
          .find((c) => c.startsWith("review_session="))
          ?.slice(15);
        const u = service.user(cookie);
        if (u.mustChange) fail(403, "请先改密");
        const lid = parse(
          z.uuid(),
          url.pathname.slice("/api/asr/live/".length),
        );
        const offset = parse(
          z.coerce
            .number()
            .nonnegative()
            .max(6 * 3600),
          url.searchParams.get("offset") || "0",
        );
        const lesson = own(service.store.state, "lessons", lid, u);
        const session = parse(z.uuid(), url.searchParams.get("session"));
        // 账号级许可是 externalAllowed（课堂页与设置页写入的都是这个字段）；
        // 旧代码引用了不存在的 externalConsent.asr，导致账号已授权仍被拒绝。
        if (!lesson.externalConsent && u.externalAllowed !== true)
          fail(422, "尚未允许外部语音处理");
        const personal = service.personalServices.asrConfig(u);
        const appId = personal?.appId ?? process.env.TENCENT_APP_ID;
        if (!service.asrFor(u).available() || !appId)
          fail(503, "实时ASR缺少密钥、AppID或外传许可，原始录音不受影响");
        const task = await service.store.write((s) => {
          const l = own(s, "lessons", lid, u);
          if (l.liveSession !== session && l.transcript.trim())
            fail(
              409,
              "当前课堂已有逐字稿，请先校对或清空后再启动新录音实时转写，避免混合不同音轨",
            );
          l.liveSession = session;
          // 不再在握手时清空 audioFileId：那会让人工时间码在切到新录音前
          // 短暂指向错误音频；关联在合并录音时统一更新。
          if (
            s.tasks.some(
              (t) =>
                t.owner === u.id &&
                t.lessonId === lid &&
                ["queued", "running"].includes(t.status),
            )
          )
            fail(409, "课堂已有任务");
          const estimate = Number(process.env.ASR_MAX_ESTIMATE_CNY || 1);
          const spent = s.usage
            .filter((t) => t.owner === u.id)
            .reduce((n, t) => n + t.estimate, 0);
          const reserved = s.tasks
            .filter(
              (t) =>
                t.owner === u.id && ["queued", "running"].includes(t.status),
            )
            .reduce((n, t) => n + t.estimate, 0);
          if (
            !Number.isFinite(estimate) ||
            estimate <= 0 ||
            spent + reserved + estimate > u.budget
          )
            fail(429, "ASR预算不足");
          const t = row(u.id, {
            lessonId: lid,
            kind: "realtime",
            serviceSource: service.personalServices.source(u, "asr"),
            session,
            status: "running",
            progress: 0,
            estimate,
            voiceId: id(),
            transcriptVersion: lesson.version,
            offset,
          });
          s.tasks.push(t);
          audit(s, u, "asr.live.start", t.id);
          return t;
        });
        if (socket.destroyed) {
          await service.store.write((s) => {
            const t = s.tasks.find((t) => t.id === task.id)!;
            t.status = "failed";
            t.error = "浏览器在建立识别前断开";
          });
          return;
        }
        wss.handleUpgrade(req, socket, head, (client) => {
          const upstream = new WebSocket(
            realtimeUrl(
              appId!,
              personal?.secretId ?? process.env.TENCENT_SECRET_ID!,
              personal?.secretKey ?? process.env.TENCENT_SECRET_KEY!,
              undefined,
              task.voiceId,
            ),
          );
          let ready = false,
            complete = false,
            finished = false,
            error = "",
            bytes = 0;
          let pending = Promise.resolve();
          let transcriptVersion = lesson.version;
          const send = (body: unknown) => {
            if (client.readyState === WebSocket.OPEN)
              client.send(JSON.stringify(body));
          };
          const close = async () => {
            if (finished) return;
            finished = true;
            clearTimeout(timeout);
            await pending;
            if (!complete && !error) error = "实时识别未完整结束，录音保存后将补全转写";
            await service.store.write((s) => {
              const t = s.tasks.find((t) => t.id === task.id)!;
              Object.assign(t, {
                status: error ? "failed" : "succeeded",
                error,
                progress: error ? 0 : 100,
                finished: now(),
                pcmHash: digest(String(bytes)),
                bytes,
                complete,
              });
              s.usage.push(
                row(u.id, {
                  taskId: t.id,
                  estimate: t.estimate,
                  label: "实时ASR保守估算费用，非真实账单",
                  success: !error,
                  serviceSource: task.serviceSource,
                }),
              );
              audit(s, u, "asr.live.finish", t.id, { bytes, status: t.status });
            });
            upstream.close();
            send({
              type: "closed",
              message: error || "实时识别已结束，原始录音另行保存",
            });
            client.close();
            if (service.store.state.lessons.find((l) => l.id === lid)?.sourceFileId)
              await service.prepareSource(u, lid).catch(() => undefined);
          };
          const timeout = setTimeout(
            () => {
              error =
                "本次实时识别已达60分钟，请重新建立识别会话；原始录音继续保存";
              void close();
            },
            60 * 60 * 1000,
          );
          upstream.on("message", (data) => {
            pending = pending
              .then(async () => {
                const msg = JSON.parse(data.toString());
                if (msg.code !== 0) {
                  error = `腾讯实时ASR返回错误码 ${msg.code}，录音继续保存`;
                  send({ type: "error", message: error });
                  void close();
                  return;
                }
                if (!ready) {
                  ready = true;
                  send({ type: "ready" });
                }
                if (msg.result?.voice_text_str) {
                  const r = msg.result;
                  send({
                    type: r.slice_type === 2 ? "final" : "partial",
                    text: r.voice_text_str,
                    start: offset + r.start_time / 1000,
                    end: offset + r.end_time / 1000,
                  });
                  if (r.slice_type === 2) {
                    await service.store.write((s) => {
                      const l = own(s, "lessons", lid, u);
                      if (l.version !== transcriptVersion)
                        fail(
                          409,
                          "实时识别期间逐字稿被修改，已停止追加以保护校对内容",
                        );
                      const start = offset + Number(r.start_time) / 1000,
                        end = offset + Number(r.end_time) / 1000;
                      // 供应商分段在声学上允许毫秒级重叠，直接入库会让后续人工校对
                      // 永远因“时间码顺序有误”保存失败；这里按上一段结束时间收拢。
                      const last = l.segments[l.segments.length - 1];
                      const normalized = Math.max(start, last ? last.end : 0);
                      if (
                        !Number.isFinite(start) ||
                        !Number.isFinite(end) ||
                        start < 0 ||
                        end < start
                      )
                        fail(422, "供应商时间码无效");
                      if (
                        l.transcript.length + String(r.voice_text_str).length >
                        200000
                      )
                        fail(422, "逐字稿已到容量上限");
                      l.segments.push({
                        start: Math.min(normalized, end),
                        end,
                        text: String(r.voice_text_str),
                      });
                      l.transcript +=
                        (l.transcript ? "\n" : "") + String(r.voice_text_str);
                      l.timingSource = "asr";
                      l.version++;
                      transcriptVersion = l.version;
                    });
                  }
                }
                if (msg.final === 1) { complete = true; void close(); }
              })
              .catch((e) => {
                error = e instanceof Error ? e.message : "实时消息解析失败";
                send({ type: "error", message: error });
                upstream.close();
                client.close();
              });
          });
          client.on("message", (data, isBinary) => {
            try {
              service.user(cookie);
              if (isBinary) {
                // 长课堂中途可能被撤销外传许可：每个音频包都重新确认，
                // 撤销后立刻停止发送，而不是等这次会话自然结束。
                const current = own(service.store.state, "lessons", lid, u);
                if (!current.externalConsent)
                  fail(422, "外部处理许可已撤销，已停止实时识别");
                const pcm = Array.isArray(data)
                  ? Buffer.concat(data)
                  : data instanceof ArrayBuffer
                    ? Buffer.from(data)
                    : data;
                bytes += pcm.length;
                if (pcm.length > 3200 || bytes > 32000 * 3600)
                  fail(422, "PCM包大小或时长超限");
                if (ready && upstream.readyState === WebSocket.OPEN)
                  upstream.send(pcm, { binary: true });
              } else {
                const msg = JSON.parse(data.toString());
                if (
                  msg.type === "end" &&
                  upstream.readyState === WebSocket.OPEN
                )
                  upstream.send(JSON.stringify({ type: "end" }));
              }
            } catch (e) {
              error = e instanceof Error ? e.message : "PCM异常";
              void close();
            }
          });
          upstream.on("error", () => {
            error =
              "腾讯实时ASR连接失败，请检查后端凭证和出网；原始录音仍独立保存";
            send({ type: "error", message: error });
            void close();
          });
          upstream.on("close", () => {
            if (!finished) {
              if (!ready) error = "腾讯实时ASR未完成握手";
              void close();
            }
          });
          client.on("close", () => {
            void close();
          });
          client.on("error", () => {
            error = "浏览器实时连接中断";
            void close();
          });
        });
      } catch (e) {
        const status =
          typeof (e as any)?.getStatus === "function"
            ? (e as any).getStatus()
            : 400;
        socket.write(
          `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\n\r\n`,
        );
        socket.destroy();
      }
    })();
  });
  return wss;
}
