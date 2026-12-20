import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../apps/api/dist/store.js';
import { ReviewService } from '../apps/api/dist/service.js';
import { pcmWav, audioDuration } from '../apps/api/dist/audio-segments.js';

// 使用真实转码器和隔离临时库，禁止调用外部识别服务。
process.env.EXTERNAL_CALLS_ENABLED = 'false';
process.env.BOOTSTRAP_PASSWORD = 'MergeFixture2026!';
const directory = await mkdtemp(join(tmpdir(), 'review-merge-'));
const service = new ReviewService(new Store(directory));
try {
  await service.init();
  const user = service.store.state.users[0];
  const lesson = await service.createLesson(user, { teacher: '合成教师', subject: '信息科技', title: '合并录音验证', date: '2026-10-19', sourceType: 'transcript' });
  await service.upload(user, lesson.id, 'transcript', '原逐字稿.txt', 'text/plain', Buffer.from('人工校对的合成原文，需要完整保留。'));
  await service.consent(user, lesson.id, { approved: true, external: true });
  const first = await service.upload(user, lesson.id, 'audio', '第一段.wav', 'audio/wav', pcmWav(Buffer.alloc(16000), 8000));
  const second = await service.upload(user, lesson.id, 'audio', '第二段.wav', 'audio/wav', pcmWav(Buffer.alloc(64000), 16000));
  const task = await service.mergeRecordings(user, lesson.id, { fileIds: [first.id, second.id], confirmed: true });
  assert.equal(task.status, 'blocked');
  const merged = service.file(user, task.fileId);
  assert.deepEqual(merged.mergedFrom, [first.id, second.id]);
  assert.equal(lesson.transcript, '人工校对的合成原文，需要完整保留。');
  assert.equal(service.store.state.files.filter(f => f.kind === 'audio').length, 3);
  const duration = await audioDuration(join(directory, merged.storage));
  assert.ok(Math.abs(duration - 3) < 0.02);
  assert.ok((await readFile(join(directory, first.storage))).length > 44);
  console.log(JSON.stringify({ mergedDuration: duration, originalsPreserved: true, transcriptPreserved: true, externalCalls: 0 }));
} finally { await service.store.close(); await rm(directory, { recursive: true, force: true }); }
