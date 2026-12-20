import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

const root = resolve('.');
const backupDir = resolve(process.argv[2] || '.backups/v1.1-stage0-20261019');
const restoreDir = resolve(process.argv[3] || '.data-restore-v11-20261019');
const sha = value => createHash('sha256').update(value).digest('hex');
const tables = ['users','sessions','teachers','lessons','files','templates','tasks','reports','revisions','audits','usage','syncs'];
function inspect(directory) {
  const db = new DatabaseSync(join(directory, 'review.sqlite'), { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('数据库完整性检查失败');
    const result = {};
    for (const table of tables) {
      const rows = db.prepare(`SELECT id,body FROM ${table} ORDER BY id`).all();
      result[table] = { count: rows.length, digest: sha(JSON.stringify(rows)) };
    }
    const rows = db.prepare('SELECT body FROM files').all().map(r => JSON.parse(r.body));
    return { tables: result, files: rows };
  } finally { db.close(); }
}
const before = inspect(backupDir), after = inspect(restoreDir);
if (JSON.stringify(before.tables) !== JSON.stringify(after.tables)) throw new Error('恢复后记录数或内容摘要不一致');
const fileChecks = [];
for (const file of before.files) {
  if (!file.storage || file.deleted) continue;
  const path = resolve(restoreDir, file.storage);
  if (!path.startsWith(restoreDir + '/') && !path.startsWith(restoreDir + '\\')) throw new Error('附件路径越界');
  const bytes = await readFile(path);
  const digest = sha(bytes);
  if (file.sha256 && file.sha256 !== digest) throw new Error('附件摘要不一致');
  fileChecks.push({ id: file.id, bytes: (await stat(path)).size, digest });
}
const report = { checkedAt: new Date().toISOString(), tables: before.tables, files: fileChecks, integrity: 'ok', restoredRowsIdentical: true, envDigest: sha(await readFile(join(root, '.env'))), production: '未连接或修改生产服务器；线上MySQL及附件需上线前专项备份' };
await mkdir('docs/evidence', { recursive: true });
await writeFile('docs/evidence/v1.1-stage0-backup.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ integrity: report.integrity, counts: Object.fromEntries(Object.entries(before.tables).map(([k,v]) => [k,v.count])), verifiedFiles: fileChecks.length, restoredRowsIdentical: true }));
