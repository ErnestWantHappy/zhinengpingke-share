export async function liveAsr(
  stream: MediaStream,
  lessonId: string,
  offset: number,
  recordingId: string,
  receive: (data: any) => void,
) {
  const context = new AudioContext({ sampleRate: 16000 });
  let source: MediaStreamAudioSourceNode | undefined,
    processor: AudioWorkletNode | undefined;
  const socket = new WebSocket(
    `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/asr/live/${lessonId}?offset=${offset}&session=${recordingId}`,
  );
  let ready = false;
  // 握手完成通常需要 2–4 秒；此前直接丢弃 PCM 会固定截掉开头一句话。
  // 先按上限缓存，连接就绪后按顺序补发，再切换为实时转发。
  const pending: ArrayBuffer[] = [];
  let pendingBytes = 0;
  const flush = () => {
    while (pending.length && socket.readyState === WebSocket.OPEN) {
      const chunk = pending.shift()!;
      pendingBytes -= chunk.byteLength;
      socket.send(chunk);
    }
  };
  socket.onopen = () => flush();
  socket.onmessage = (e) => {
    const message = JSON.parse(e.data);
    if (message.type === "ready") {
      ready = true;
      flush();
    }
    receive(message);
  };
  socket.onerror = () =>
    receive({
      type: "error",
      message: "实时ASR连接不可用；原始录音继续独立保存",
    });
  socket.onclose = () => {
    ready = false;
    receive({
      type: "closed",
      message: "实时识别连接已关闭；可在录后重新转写",
    });
    void context.close();
  };
  try {
    await context.audioWorklet.addModule("/pcm-worklet.js");
    if (context.sampleRate < 16000) throw new Error("浏览器音频采样率不足16k");
    source = context.createMediaStreamSource(stream);
    processor = new AudioWorkletNode(context, "classroom-pcm");
    processor.port.onmessage = (e) => {
      // WebSocket 仍在连接中时不能直接丢弃：那会固定截掉课堂开头的一句话。
      // 连接中就按握手同样的上限缓存，open 后由 flush 顺序补发。
      if (!ready) {
        // 约 10 秒音频（16k × 2 字节）足够覆盖握手；超出才丢弃，避免内存无限增长。
        const data = e.data as ArrayBuffer;
        if (pendingBytes + data.byteLength > 16000 * 2 * 10) return;
        pending.push(data);
        pendingBytes += data.byteLength;
        if (socket.readyState === WebSocket.OPEN) flush();
        return;
      }
      if (socket.bufferedAmount > 32000 * 3) {
        ready = false;
        receive({
          type: "error",
          message: "实时识别网络阻塞，已停止发送；录音本地保存不受影响",
        });
        socket.close();
        return;
      }
      socket.send(e.data);
    };
    source.connect(processor);
    processor.connect(context.destination);
    await context.resume();
  } catch (e) {
    socket.close();
    await context.close();
    throw e;
  }
  return () => {
    ready = false;
    source?.disconnect();
    processor?.disconnect();
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "end" }));
      setTimeout(() => socket.close(), 3000);
    } else socket.close();
    void context.close();
  };
}
