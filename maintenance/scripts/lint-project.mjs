/**
 * 全量静态检查：专找「编译不报错、运行时静默失效」的问题。
 *
 * miniprogram-ci 编译只保证语法和 json 合法；下面这些它不管：
 *   · wxml 里 bindtap="foo"，而 js 里根本没有 foo —— 点了没反应，不报错
 *   · usingComponents / app.json 里的路径指错
 *   · wxml / wxss / js 引用的本地图片、脚本不存在 —— 运行时 404 或白图
 *   · js 语法（acorn，module 模式）
 *   · wxml 里 wx:for 没有 wx:key
 *
 * 用法：
 *   node maintenance/scripts/lint-project.mjs
 *   node maintenance/scripts/lint-project.mjs --out .workbuddy/lint-report.txt
 * 退出码：0 无「错误」级问题；1 有
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// 用 @babel/parser 而不是 acorn：仓库里锁的 acorn 是 6.4.2，
// 它认不得 ecmaVersion: "latest"（传字符串会死循环几十秒），也不支持 ?. 和 ??。
const { parse: babelParse } = require('@babel/parser');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MP = path.join(ROOT, 'miniprogram');

const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git', 'packages', 'dist', 'miniprogram_dist']);
const issues = [];   // { level, rule, file, line, msg }
const add = (level, rule, file, line, msg) =>
  issues.push({ level, rule, file: path.relative(ROOT, file).replace(/\\/g, '/'), line, msg });

/* ---------------- 遍历 ---------------- */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), out);
    } else {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

const t0 = Date.now();
const tick = label => process.stderr.write(`  … ${label} ${Date.now() - t0}ms\n`);
const files = walk(MP);
// 压缩过的三方库（threejs、weui 等）不是我们维护的代码，正则扫它还会触发灾难性回溯，直接跳过
const BIG = 300 * 1024;
const isVendor = f => /[\\/](vendor|packages|weui)[\\/]/.test(f);
const scannable = files.filter(f => !isVendor(f) && fs.statSync(f).size <= BIG);
tick(`walk ${files.length} 个文件，可扫 ${scannable.length}`);
const byExt = ext => files.filter(f => f.endsWith(ext));
const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const exists = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

/* ---------------- 1. js 语法 ---------------- */
// 三方压缩库不解析：acorn 在 583KB 的 threejs-miniprogram.js 上会卡死几十秒，
// 那是编译产物、不是我们维护的源码，语法正确性由上游和编译器保证。
const syntaxTargets = byExt('.js').filter(f => !isVendor(f) && fs.statSync(f).size <= BIG);
const syntaxSkipped = byExt('.js').filter(f => isVendor(f) || fs.statSync(f).size > BIG);
const astCache = new Map();   // absPath -> ast，后面几节复用，不重复解析
for (const f of syntaxTargets) {
  const src = read(f);
  try {
    const ast = babelParse(src, { sourceType: 'module', errorRecovery: true, allowReturnOutsideFunction: true });
    astCache.set(f, ast);
    for (const e of ast.errors || []) {
      add('error', 'js-syntax', f, (e.loc && e.loc.line) || 0, String(e.message).slice(0, 140));
    }
  } catch (e) {
    add('error', 'js-syntax', f, (e.loc && e.loc.line) || 0, String(e.message).slice(0, 140));
  }
}

tick('js 语法');

/* ---------------- 1b. wxs 语法 ---------------- */
// wxs 是受限的 JS 子集，写错一个字符整段渲染逻辑就静默失效，编译器只给一条不显眼的警告
for (const f of byExt('.wxs')) {
  const src = read(f);
  try {
    babelParse(src, { sourceType: 'script', errorRecovery: true, allowReturnOutsideFunction: true });
  } catch (e) {
    add('error', 'wxs-syntax', f, (e.loc && e.loc.line) || 0, String(e.message).slice(0, 140));
  }
}

/* ---------------- 2. app.json 页面四件套 ---------------- */
const appJsonPath = path.join(MP, 'app.json');
let appJson = {};
try { appJson = JSON.parse(read(appJsonPath)); } catch (e) {
  add('error', 'app-json', appJsonPath, 0, '解析失败: ' + e.message);
}

const pages = [...(appJson.pages || [])];
for (const sp of appJson.subPackages || appJson.subpackages || []) {
  for (const p of sp.pages || []) pages.push(path.posix.join(sp.root, p));
}

for (const p of pages) {
  for (const ext of ['.js', '.wxml', '.json']) {
    const abs = path.join(MP, p + ext);
    if (!exists(abs)) add('error', 'page-missing', path.join(MP, p + ext), 0, `app.json 声明了 ${p}，缺 ${ext}`);
  }
}

/* ---------------- 3. usingComponents + 组件四件套 ---------------- */
const allJson = files.filter(f => f.endsWith('.json') && !f.endsWith('app.json') && !f.includes('sitemap') && !f.includes('project.'));
for (const f of allJson) {
  let j;
  try { j = JSON.parse(read(f)); } catch (e) {
    add('error', 'json-parse', f, 0, e.message);
    continue;
  }
  const uc = j.usingComponents;
  if (!uc) continue;
  for (const [tag, spec] of Object.entries(uc)) {
    if (typeof spec !== 'string') continue;
    const base = spec.startsWith('/') ? path.join(MP, spec) : path.resolve(path.dirname(f), spec);
    const missing = ['.json', '.wxml', '.js'].filter(ext => !exists(base + ext));
    if (missing.length) {
      add('error', 'component-missing', f, 0, `usingComponents["${tag}"] → ${spec}，缺 ${missing.join(' ')}`);
    }
  }
}

/* ---------------- 4. wxml 事件绑定的方法存在性 ---------------- */
/*
 * 走 AST 建「本文件定义了哪些方法」的表，比正则准：
 *   正则把注释/字符串里出现的名字当成已定义（漏报），
 *   也被别处同名对象的 key 蒙过去（同样漏报）。
 * 只看 Page()/Component()/Behavior() 的配置对象，不去扫文件里所有对象字面量 ——
 * 页面里到处是 `{...item}` 这种数据处理，按「任何展开都算动态」会把半个项目误判掉。
 * 真正推不准的三种情况才放弃：配置对象里有展开、有 behaviors、Object.assign(this, ...)。
 */
const IGNORE_KEYS = new Set(['loc', 'start', 'end', 'range', 'leadingComments', 'trailingComments',
  'innerComments', 'extra', 'comments', 'tokens', 'type']);

function walkAst(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const c of node) walkAst(c, fn); return; }
  if (typeof node.type !== 'string') return;
  fn(node);
  for (const k of Object.keys(node)) {
    if (IGNORE_KEYS.has(k)) continue;
    const v = node[k];
    if (v && typeof v === 'object') walkAst(v, fn);
  }
}

const isThisDot = n => n && n.type === 'MemberExpression' && !n.computed &&
  n.object && n.object.type === 'ThisExpression' && n.property && n.property.type === 'Identifier';

const CONFIG_CALLEES = new Set(['Page', 'Component', 'Behavior']);
const NESTED_METHOD_KEYS = new Set(['methods', 'observers', 'lifetimes', 'pageLifetimes']);

function collectDefined(ast) {
  const names = new Set();
  let dynamic = false;
  let sawConfig = false;

  const readConfig = (obj, depth) => {
    if (!obj || obj.type !== 'ObjectExpression') { dynamic = true; return; }
    for (const p of obj.properties || []) {
      if (p.type === 'SpreadElement') { dynamic = true; continue; }
      const k = p.key;
      if (!k || k.computed) { dynamic = true; continue; }
      const kname = k.type === 'Identifier' ? k.name : k.type === 'StringLiteral' ? k.value : null;
      if (kname == null) { dynamic = true; continue; }
      names.add(kname);
      if (kname === 'behaviors') dynamic = true;                 // 方法来自 behavior，看不到
      if (depth < 2 && NESTED_METHOD_KEYS.has(kname)) readConfig(p.value, depth + 1);
    }
  };

  walkAst(ast.program || ast, n => {
    if (n.type === 'CallExpression') {
      const c = n.callee;
      if (c && c.type === 'Identifier' && CONFIG_CALLEES.has(c.name)) {
        sawConfig = true;
        readConfig(n.arguments && n.arguments[0], 0);
      }
      if (c && c.type === 'MemberExpression' && !c.computed &&
          c.object && c.object.type === 'Identifier' && c.object.name === 'Object' &&
          c.property && c.property.name === 'assign' &&
          n.arguments && n.arguments[0] && n.arguments[0].type === 'ThisExpression') {
        dynamic = true;                                          // Object.assign(this, {...})
      }
    }
    if (n.type === 'AssignmentExpression' && isThisDot(n.left)) names.add(n.left.property.name);
  });

  if (!sawConfig) dynamic = true;      // 没有 Page/Component 调用，可能被工厂函数包过
  return { names, dynamic };
}

const defined = new Map();
for (const [f, ast] of astCache) defined.set(f, collectDefined(ast));

const EVENT_RE = /\s(?:bind|catch|mut-bind|capture-bind|capture-catch)(?::)?([a-zA-Z]+)\s*=\s*["']([^"']+)["']/g;
let handlerSkipped = 0;
for (const wxml of byExt('.wxml')) {
  const src = read(wxml);
  const jsPath = wxml.replace(/\.wxml$/, '.js');
  if (!exists(jsPath)) continue;
  const d = defined.get(jsPath);
  if (!d) continue;                        // js 解析失败或属于 vendor，已单独报过
  if (d.dynamic) { handlerSkipped++; continue; }

  const seen = new Set();
  let m;
  while ((m = EVENT_RE.exec(src))) {
    const handler = m[2].trim();
    // 动态绑定、空值跳过
    if (!handler || handler.includes('{{') || seen.has(handler)) continue;
    seen.add(handler);
    if (!d.names.has(handler)) {
      const line = src.slice(0, m.index).split('\n').length;
      add('warn', 'handler-missing', wxml, line, `bind${m[1]}="${handler}"，但同目录 js 里没有 ${handler}（点了不会有反应）`);
    }
  }
}

/* ---------------- 5. wxml 本地资源 ---------------- */
const LOCAL_ASSET_RE = /["'](\/(?:pages|images|utils|components)\/[^"'{}]+\.(?:png|jpg|jpeg|svg|gif|webp))["']/g;
for (const f of scannable.filter(f => /\.(wxml|wxss|js|json)$/.test(f))) {
  const src = read(f);
  let m;
  while ((m = LOCAL_ASSET_RE.exec(src))) {
    const abs = path.join(MP, m[1]);
    if (!exists(abs)) {
      const line = src.slice(0, m.index).split('\n').length;
      add('error', 'asset-missing', f, line, m[1]);
    }
  }
}

tick('组件/资源引用');

/* ---------------- 6. wxss @import ---------------- */
const IMPORT_CSS_RE = /@import\s+["']([^"']+)["']/g;
for (const f of byExt('.wxss')) {
  const src = read(f);
  let m;
  while ((m = IMPORT_CSS_RE.exec(src))) {
    const spec = m[1];
    const abs = spec.startsWith('/') ? path.join(MP, spec) : path.resolve(path.dirname(f), spec);
    if (!exists(abs)) {
      const line = src.slice(0, m.index).split('\n').length;
      add('error', 'wxss-import-missing', f, line, spec);
    }
  }
}

/* ---------------- 7. js import ---------------- */
const IMPORT_JS_RE = /(?:import\s+(?:[\w*{}\s,$]+?)\s+from\s*|require\s*\()\s*["']([^"']+)["']/g;
for (const f of byExt('.js')) {
  const src = read(f);
  let m;
  while ((m = IMPORT_JS_RE.exec(src))) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;          // 绝对路径/包名交给编译器
    const base = path.resolve(path.dirname(f), spec);
    const cands = [base, base + '.js', base + '.mjs', path.join(base, 'index.js')];
    if (!cands.some(exists)) {
      const line = src.slice(0, m.index).split('\n').length;
      add('error', 'js-import-missing', f, line, spec);
    }
  }
}

/* ---------------- 8. wxml wx:for 缺 wx:key ---------------- */
// 只查同一标签内的属性，跨标签不算
// 线性扫描：贪婪吃 [^<>]*，不做引号状态机（wxml 属性里几乎不会出现 >）。
// 之前用的 (?:[^>"']|"[^"]*"|'[^']*')*? 在大文件上会指数回溯。
const TAG_RE = /<([a-zA-Z][\w-]*)([^<>]*)>/g;
const attrVal = (attrs, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(attrs);
  return m ? m[1].trim() : null;
};
for (const wxml of byExt('.wxml')) {
  const src = read(wxml);
  let m;
  while ((m = TAG_RE.exec(src))) {
    const attrs = m[2];
    if (!/\bwx:for\s*=/.test(attrs)) continue;
    const line = src.slice(0, m.index).split('\n').length;
    if (!/\bwx:key\s*=/.test(attrs)) {
      add('warn', 'wxfor-nokey', wxml, line, `<${m[1]}> 有 wx:for 但没有 wx:key`);
      continue;
    }
    // wx:key 要写 item 上的属性名（或 *this）。写成 wx:for-index 的名字是最常见的错法：
    // item 上根本没有这个字段，等于没写 key，列表复用时还是按位置猜。
    const key = attrVal(attrs, 'wx:key');
    const idxName = attrVal(attrs, 'wx:for-index') || 'index';
    const itemName = attrVal(attrs, 'wx:for-item') || 'item';
    if (key && key === idxName) {
      add('warn', 'wxkey-index', wxml, line,
        `<${m[1]}> wx:key="${key}" 写成了索引变量名，${itemName} 上没有 ${key} 字段，等于没写 key`);
    }
  }
}

tick('wx:for 检查');

/* ---------------- 9. 页面跳转目标存在性 ---------------- */
// 跳到不存在的页面，编译不报错，点下去才 "page not found"。
const pageSet = new Set(pages.map(p => p.replace(/^\//, '')));
const tabList = (appJson.tabBar && appJson.tabBar.list) || [];
const tabPages = new Set(tabList.map(t => (t.pagePath || '').replace(/^\//, '')));
const NAV_RE = /\bwx\.(navigateTo|redirectTo|reLaunch|switchTab)\s*\(\s*\{[^}]*?url\s*:\s*(["'`])([^"'`]+)\2/g;
for (const f of scannable.filter(f => f.endsWith('.js') && !isVendor(f))) {
  const src = read(f);
  let m;
  while ((m = NAV_RE.exec(src))) {
    const raw = m[3];
    if (raw.includes('${') || raw.includes('{{')) continue;   // 动态拼接，静态看不出
    const target = raw.split('?')[0].replace(/^\//, '');
    if (!target) continue;
    const line = src.slice(0, m.index).split('\n').length;
    if (!pageSet.has(target)) {
      add('error', 'nav-target-missing', f, line, `wx.${m[1]} → /${target}，app.json 里没有这个页面`);
      continue;
    }
    const isTab = tabPages.has(target);
    if (m[1] === 'switchTab' && !isTab) {
      add('warn', 'nav-mode', f, line, `switchTab → /${target}，但它不是 tabBar 页，会失败`);
    }
    if (m[1] === 'navigateTo' && isTab) {
      add('warn', 'nav-mode', f, line, `navigateTo → /${target}，它是 tabBar 页，应该用 switchTab`);
    }
  }
}

/* ---------------- 10. tabBar 校验 ---------------- */
for (const t of tabList) {
  const p = (t.pagePath || '').replace(/^\//, '');
  if (!p) { add('error', 'tabbar', appJsonPath, 0, 'tabBar 有一项没有 pagePath'); continue; }
  if (!pageSet.has(p)) add('error', 'tabbar', appJsonPath, 0, `tabBar pagePath "/${p}" 不在 app.json 的 pages 里`);
  for (const key of ['iconPath', 'selectedIconPath']) {
    const ic = t[key];
    if (!ic) continue;
    if (/^https?:/.test(ic)) continue;
    if (!exists(path.join(MP, ic))) add('error', 'tabbar', appJsonPath, 0, `tabBar "${p}" 的 ${key} 不存在：${ic}`);
  }
}

/* ---------------- 11. 未使用的 import（info 级，历史遗留多） ---------------- */
for (const [f, ast] of astCache) {
  const body = ast.program && ast.program.body;
  if (!Array.isArray(body)) continue;
  const imports = [];
  for (const st of body) {
    if (st.type !== 'ImportDeclaration') continue;
    for (const sp of st.specifiers || []) {
      const nm = sp.local && sp.local.name;
      if (nm && nm !== '_') imports.push({ nm, line: sp.loc ? sp.loc.start.line : 0 });
    }
  }
  if (!imports.length) continue;
  // ImportSpecifier 自己也算一次 Identifier，所以「只出现一次」即未使用
  const counts = new Map();
  walkAst(ast.program, n => { if (n.type === 'Identifier') counts.set(n.name, (counts.get(n.name) || 0) + 1); });
  for (const im of imports) {
    if ((counts.get(im.nm) || 0) <= 1) {
      add('info', 'import-unused', f, im.line, `import 了 ${im.nm} 但没用到`);
    }
  }
}

/* ---------------- 12. 未声明的组件标签 ---------------- */
// <item> 这种既不是原生标签、usingComponents 里也没声明的，渲染层只会打一条
// "component not found"，页面照样跑 —— 属于最难发现的一类。
const NATIVE_TAGS = new Set(`view text image button input scroll-view swiper swiper-item navigator icon
rich-text textarea video audio camera canvas map cover-view cover-image movable-area movable-view
movable-view-icon picker picker-view picker-view-column checkbox checkbox-group radio radio-group switch
slider label form progress block slot template import include wxs page-meta navigation-bar root-portal
match-media page-container share-element open-data web-view functional-page-navigator editor
keyboard-accessory live-player live-pusher voip-room ad ad-custom official-account channel-live
channel-video grid-view list-view sticky-header sticky-section span`.split(/\s+/).filter(Boolean));
const globalUC = new Set(Object.keys(appJson.usingComponents || {}));
const TAG_OPEN_RE = /<([a-zA-Z][\w-]*)/g;
for (const wxml of byExt('.wxml')) {
  const src = read(wxml);
  const jsonPath = wxml.replace(/\.wxml$/, '.json');
  const uc = new Set(globalUC);
  if (exists(jsonPath)) {
    try {
      const j = JSON.parse(read(jsonPath));
      for (const k of Object.keys(j.usingComponents || {})) uc.add(k);
    } catch { /* json 解析错误已在第 3 节报过 */ }
  }
  const seen = new Set();
  let m;
  while ((m = TAG_OPEN_RE.exec(src))) {
    const tag = m[1];
    if (NATIVE_TAGS.has(tag) || uc.has(tag) || seen.has(tag)) continue;
    seen.add(tag);
    const line = src.slice(0, m.index).split('\n').length;
    add('warn', 'tag-undeclared', wxml, line, `<${tag}> 不是原生标签，也没有在 usingComponents 里声明`);
  }
}

/* ---------------- 13. CSS 变量从未定义 ---------------- */
// var(--x) 指向一个全项目都没有 --x: 的地方，声明整条失效（无 fallback 时），
// 但编译、渲染都不报错 —— 颜色/间距就这么静默丢了。
// 只查「任何文件里都没定义过」的，天然避开跨组件继承（父组件在 popup.wxss 里定义、
// 子组件里用）和 JS 内联样式注入这两种合法情况。
const VAR_DEF_RE = /--([a-zA-Z0-9_-]+)\s*:/g;
const definedVars = new Set();
for (const f of files.filter(f => /\.(wxss|wxml|js)$/.test(f))) {
  const src = read(f);
  let m;
  while ((m = VAR_DEF_RE.exec(src))) definedVars.add(m[1]);
}
const VAR_USE_RE = /var\(\s*--([a-zA-Z0-9_-]+)\s*(,?)/g;
for (const f of files.filter(f => /\.(wxss|wxml)$/.test(f))) {
  if (isVendor(f)) continue;
  const src = read(f);
  let m;
  while ((m = VAR_USE_RE.exec(src))) {
    if (definedVars.has(m[1])) continue;
    const hasFallback = m[2] === ',';
    const line = src.slice(0, m.index).split('\n').length;
    add(hasFallback ? 'info' : 'warn', 'css-var-undefined', f, line,
      hasFallback
        ? `var(--${m[1]}) 全项目都没有定义，好在写了 fallback，取值永远走 fallback`
        : `var(--${m[1]}) 全项目都没有定义且没有 fallback，这条声明在真机上整条失效`);
  }
}

const order = { error: 0, warn: 1, info: 2 };
issues.sort((a, b) => order[a.level] - order[b.level] || a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file));

const byRule = {};
for (const it of issues) {
  byRule[it.rule] = byRule[it.rule] || { error: 0, warn: 0, info: 0 };
  byRule[it.rule][it.level]++;
}

const tally = { error: 0, warn: 0, info: 0 };
for (const it of issues) tally[it.level]++;

const lines = [];
lines.push(`全量静态检查  ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`);
lines.push(`扫描 ${files.length} 个文件（miniprogram/），发现 ${issues.length} 项` +
  `（error ${tally.error} / warn ${tally.warn} / info ${tally.info}）`);
if (handlerSkipped) lines.push(`跳过事件绑定检查 ${handlerSkipped} 个页面/组件（用了 behaviors 或对象展开，静态推不准）`);
lines.push('');
lines.push('按规则汇总：');
for (const [rule, c] of Object.entries(byRule).sort((a, b) => b[1].error - a[1].error || b[1].warn - a[1].warn)) {
  lines.push(`  ${rule.padEnd(24)} error ${String(c.error).padStart(3)}   warn ${String(c.warn).padStart(3)}   info ${String(c.info).padStart(3)}`);
}
lines.push('');
for (const level of ['error', 'warn', 'info']) {
  const list = issues.filter(i => i.level === level);
  if (!list.length) continue;
  lines.push(`--- ${level.toUpperCase()} (${list.length}) ---`);
  for (const it of list) {
    lines.push(`  [${it.rule}] ${it.file}:${it.line}  ${it.msg}`);
  }
  lines.push('');
}

const report = lines.join('\n');
console.log(report);

const out = path.resolve(ROOT, argOf('--out', '.workbuddy/lint-report.txt'));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, report, 'utf8');
console.log(`\n报告已写入 ${path.relative(ROOT, out)}`);

process.exit(issues.some(i => i.level === 'error') ? 1 : 0);
