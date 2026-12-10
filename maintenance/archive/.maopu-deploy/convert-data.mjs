// 把 cos 分支导出的 data/*.json（{items:[...]} 结构）转成 maintenance/initDatabase/*.jsonl（每行一个文档）
// 日期字段保留 ISO 字符串，由 initData.js 在 insertOne 前统一转 Date。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:/Users/yzx49/OneDrive/Pao/04Designing/MiniProgram/MaoPu';
const SRC = path.join(ROOT, '.maopu-deploy/restore');
const DST = path.join(ROOT, 'maintenance/initDatabase');

// 要转 Date 的字段名（库中确为 date 类型的字段）
// cat: create_time / update_time / mphoto / adopt_time(非空) / missing_time / deceased_time
// photo: create_date / mdate
// comment: create_date
// 注意：birthday / shooting_date / adopt_time 是 picker 用的纯日期字符串，不转。

const files = ['cat', 'photo', 'comment', 'news'];

for (const name of files) {
  const srcFile = path.join(SRC, `${name}.json`);
  if (!fs.existsSync(srcFile)) {
    console.log(`${name}: 跳过（源文件不存在）`);
    continue;
  }
  const raw = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
  const items = Array.isArray(raw) ? raw : (raw.items || []);
  const lines = items.map((doc) => JSON.stringify(doc));
  const outFile = path.join(DST, `${name}.jsonl`);
  fs.writeFileSync(outFile, lines.join('\n') + (lines.length ? '\n' : ''));
  console.log(`${name}: ${items.length} 条 → ${path.basename(outFile)}`);
}
console.log('转换完成');
