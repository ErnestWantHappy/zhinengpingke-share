// 以单声道16位PCM、40ms一包输出；与MediaRecorder原始分片保存完全独立。
class ClassroomPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = [];
    this.phase = 0;
    this.ratio = sampleRate / 16000;
    this.previous = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.phase += 1;
      this.previous += 0.6 * (input[i] - this.previous);
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.previous));
        this.samples.push(s < 0 ? s * 32768 : s * 32767);
        if (this.samples.length === 640) {
          const pcm = new Int16Array(this.samples);
          this.port.postMessage(pcm.buffer, [pcm.buffer]);
          this.samples = [];
        }
      }
    }
    return true;
  }
}
registerProcessor("classroom-pcm", ClassroomPcm);
