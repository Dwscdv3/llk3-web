/* 校验「已发布的单文件网页」里内联的那份 core 是不是新算法（node work/check_built.js）
 * 不启浏览器：直接把 <script> 里的 core 抠出来在 node 里跑。
 */
const fs = require('fs');
const path = require('path');

const assert = require('node:assert/strict');
const codec = require('../tools/web_pack.cjs');
const dir = process.argv.slice(2).find(arg => arg !== '--android8') || path.join(__dirname, '..', 'web');
const script = name => codec.minify(codec.source(name));
const {reader, hash} = codec;
const template = codec.source('index.html');
const css = codec.minify(codec.classicCss(codec.source('98.css')+'\n') + '\n' +
  [...template.matchAll(/<style>\n([\s\S]*?)<\/style>/g)][1][1], 'css');
const expectJS = ['core.js', 'music.js', 'ui.js'].map(script);
const touchSrc = file => codec.source('enhanced/' + file);
const bundle = (...files) => codec.minify(files.map(touchSrc).join('\n')+'\n');
const touchJS = [script('core.js'),script('enhanced/music.js'),bundle('board.js','round.js'),bundle('view.js','player.js','ui.js')];
const touchCSS = codec.minify(touchSrc('style.css'),'css');
function checkTouchAssets(a, avif) {
  assert.equal(Object.keys(a.bg).length,22);
  for (const k of ['frames','credit','hud']) assert.ok(a[k].startsWith('data:image/png;'));
  assert.ok(!('pause' in a));
  assert.ok(!('pause' in a.sfx));
  for (const src of [a.title,...Object.values(a.bg)])
    assert.ok(src.startsWith(avif ? 'data:image/avif;' : 'data:image/jpeg;'));
  assert.equal(a.hudMeta.life.w,19);
}

async function checkCodec() {
  // 13 与 8 互素，覆盖所有尾部补位、空输入和最高位为 1 的字节。
  for (let n=0; n<=32; n++) {
    const src = Buffer.from(Array.from({length:n}, (_,i)=>(i*71+255)&255));
    const encoded = codec.encode(src);
    assert.doesNotMatch(encoded,/[<"\\]/);
    assert.deepEqual(Buffer.from(reader.bytes(encoded)),src);
  }
  assert.throws(()=>reader.bytes(''), /长度/);
  assert.throws(()=>reader.bytes(reader.abc[5]+'<<'), /编码/);
  assert.throws(()=>reader.bytes(reader.abc[5]+reader.abc[0]+reader.abc[3]), /尾部/);
  const vendor = ['no wasm','different worklet'];
  assert.deepEqual(await reader.synth(codec.packSynth(...vendor)),vendor);
  const bad = '<script type="application/json" id="llk-pack">{"version":1,"digest":"0","media":[]}</script>';
  assert.throws(()=>codec.manifest(bad), /校验/);
  console.log('ok   编码边界、损坏数据和合成器回退');
}

async function checkPages() {
  await checkCodec();
  let core;
  for (const [ed, label] of [['faithful', '忠实复刻版'], ['enhanced', '现代重制版']]) for (const tag of ['', '.min']) {
    const file = '连连看3-' + label + tag + '.html';
    const page = fs.readFileSync(path.join(dir,file),'utf8').replace(/\r\n/g,'\n');
    const modern = ed === 'enhanced';
    assert.ok(page.includes('<title>连连看3 · ' + label + '</title>'),file);
    assert.ok(page.includes('window.__EDITION = "'+ed+'";'),file);
    assert.equal(page.includes('id="board"'),modern);
    assert.doesNotMatch(page,/__(?:ASSETS|EDITION|CSS98|FAVICON|CORE|MUSIC|UI|SYNTH_LIB|SPESSA_PROC|LZ_SCRIPT)__/);
    assert.ok(page.includes(script('packed.js')), '加载器不是当前版本');
    const pkg = codec.manifest(page);
    const [style, code] = JSON.parse(await reader.source(pkg.ui));
    assert.equal(hash(style),hash(modern ? touchCSS : css),file+' CSS');
    assert.equal(code.length,5);
    for (const js of code) new Function(js);
    const expected = modern ? touchJS : expectJS;
    assert.deepEqual(code.slice(1,1+expected.length).map(hash),expected.map(hash),file+' JS');
    core = code[1];
    const assets = await reader.resources(pkg.media);
    const photos = {title: 'ui/title_screen.jpg'};
    if (!modern) photos.pause = 'ui/pause_screen.jpg';
    for (const k of Object.keys(assets.bg)) photos[k] = 'backgrounds/' + k + '.jpg';
    for (const [key, original] of Object.entries(photos)) {
      const uri = assets.bg[key] || assets[key];
      if (tag) assert.ok(uri.startsWith('data:image/avif;'),file+' '+key);
      else {
        const raw = fs.readFileSync(path.join(__dirname,'../extracted/images',original));
        assert.ok(uri === 'data:image/jpeg;base64,' + raw.toString('base64'),file+' 原图不符 '+key);
      }
    }
    if (modern) {
      assert.deepEqual([Object.keys(assets.sfx).length,Object.keys(assets.midi).length],[13,17]);
      checkTouchAssets(assets,!!tag);
      assert.equal(assets.musicProfile,!!tag ? 'aac' : 'standard');
    } else assert.deepEqual([assets.bg, assets.sfx, assets.help.pages, assets.midi].map(s => Object.keys(s).length), [22,15,12,17]);
    assert.equal(Boolean(assets.dls.aac),!!tag);
    assert.equal(Boolean(assets.dls.flac),!tag);
    assert.ok(Object.values(assets.midi).every(v=>v.gz));
    assert.ok(assets.tiles.startsWith(tag ? 'data:image/avif;' : 'data:image/png;'));
    assert.ok(Object.values(assets.sfx).every(s=>s.startsWith(tag?'data:audio/mp4;':'data:audio/wav;')));
    const synth=await reader.synth(pkg.synth);
    assert.deepEqual(synth.map(hash),['spessasynth.min.js','spessasynth_processor.min.js'].map(n=>hash(codec.source('vendor/'+n))));
    console.log('ok   '+file+' 源码、资源、合成器和处理器回读');
  }
  if (process.argv.includes('--android8')) checkAndroid8();
  return core;
}

function checkAndroid8() {
  const android = fs.readFileSync(path.join(dir,'连连看3-现代重制版-Android8.html'),'utf8');
  assert.ok(android.includes('<title>连连看3 · 现代重制版</title>'));
  assert.doesNotMatch(android,/AudioWorklet|DecompressionStream|WebAssembly|image\/avif|audio\/mp4|__ANDROID_MUSIC__/);
  const scripts = [...android.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  for (const js of scripts) new Function(js);
  const win = {};
  new Function('window',scripts.find(s=>s.includes('window.ASSETS=')))(win);
  assert.equal(win.__EDITION,'enhanced');
  assert.equal(Buffer.from(win.ASSETS.dls,'base64').subarray(0,4).toString(),'RIFF');
  assert.equal(Object.keys(win.ASSETS.midi).length,17);
  assert.ok(Object.values(win.ASSETS.midi).every(s=>Buffer.from(s,'base64').subarray(0,4).toString()==='MThd'));
  assert.equal(Object.keys(win.ASSETS.sfx).length,13);
  assert.ok(win.ASSETS.tiles.startsWith('data:image/png;'));
  checkTouchAssets(win.ASSETS,false);
  assert.equal(win.ASSETS.musicProfile,'android8');
  console.log('ok   Android 8 独立加载器、PCM 波表与 17 首原始 MIDI');
}

checkPages().then(core=>{
const win = {};
new Function('window', 'module', core)(win, undefined);
const L = win.LLK;

let fail = 0;
const chk = (n, c, x) => { if (!c) { fail++; console.log('FAIL ' + n + ' ' + (x || '')); } else console.log('ok   ' + n + ' ' + (x || '')); };

chk('内联 core 有 kindOf/dealSeq', typeof L.kindOf === 'function' && typeof L.dealSeq === 'function');
chk('内联 core 已无 makeTypes', typeof L.makeTypes === 'undefined');

// Easy 开局 100 盘：图案 1..21 各 4 张、右下角恒为 21、必有可消对
let badSet = 0, badLast = 0, noPair = 0;
for (let i = 0; i < 100; i++) {
  const g = L.newBoard(12, 7);
  const m = {};
  for (let k = 0; k < g.length; k++) m[g[k]] = (m[g[k]] || 0) + 1;
  const keys = Object.keys(m).map(Number).sort((a, b) => a - b);
  if (keys.length !== 21 || !keys.every(k => m[k] === 4)) badSet++;
  if (g[83] !== 21) badLast++;
  if (!L.firstPair(g, 12, 7)) noPair++;
}
chk('Easy 图案集合 = 1..21 各 4 张', badSet === 0, badSet + '/100');
chk('Easy 右下角恒为图案 21（= 图集索引 20）', badLast === 0, badLast + '/100');
chk('Easy 开局必有可消对', noPair === 0, noPair + '/100');

// 同型判定：35..38 互相可配，39..42 互相可配，34 与 35 不可配
chk('kindOf 35/36/37/38 同型', [35, 36, 37, 38].every(p => L.kindOf(p) === 35));
chk('kindOf 39..42 同型', [39, 40, 41, 42].every(p => L.kindOf(p) === 39));
chk('kindOf 34 与 35 不同型', L.kindOf(34) !== L.kindOf(35));

// 计分口径（2026-12-11 按原版 0x4a0cc0 / 0x4988fa 对齐）：过关秒 trunc、关数项 +1 档、生命/提示按 +1 后
chk('scoreSec 不足 1 秒向上取整', L.scoreSec(200, 150500) === 50, L.scoreSec(200, 150500));
chk('timeGain 正好剩 10 秒退 4 秒', L.timeGain(200, 190000) === 4000, L.timeGain(200, 190000));
chk('clearBonus 第 1 关 = 770', L.clearBonus(0, 150, 2, 4) === 770, L.clearBonus(0, 150, 2, 4));
chk('clearBonus 第 11 关 = 7030', L.clearBonus(10, 10, 4, 8) === 7030, L.clearBonus(10, 10, 4, 8));
// 时间耗尽与通关生命分在 test_round.js 运行实际路径验证，压缩后不依赖变量名。

console.log(fail ? '\n有 ' + fail + ' 项不通过' : '\n全部通过');
process.exitCode = fail ? 1 : 0;
}).catch(e=>{ console.error(e); process.exitCode = 1; });
