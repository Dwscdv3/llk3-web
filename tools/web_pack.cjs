// 发布版后处理。stdin 是 build_web.py 生成的未裁剪模板，stdout 是单文件 HTML。
// --assets 只回读默认版的资源，供 reinject_web.py 使用，不执行待回读页内的代码。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const esbuild = require('esbuild');
const source = file => fs.readFileSync(path.join(root,'web/src',file),'utf8').replace(/\r\n/g,'\n');
const reader = require('../web/src/packed.js')(zlib.inflateRawSync, u => Buffer.from(u).toString('base64'));
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const inflate = gz => zlib.inflateRawSync(Buffer.from(gz,'base64')).toString('utf8');
const compressed = x => encode(zlib.deflateRawSync(x,{level:9,memLevel:9}));

function encode(buf) {
  // 仅用可打印 ASCII。首符记录 0..12 个补位，避免额外输出一个字节。
  const abc = reader.abc;
  const pairs = Math.ceil(buf.length*8/13);
  const out = Buffer.allocUnsafe(1+pairs*2);
  out[0] = abc.charCodeAt(pairs*13-buf.length*8);
  let acc=0, bits=0, pos=1;
  function push(v) {
    out[pos++]=abc.charCodeAt(v%91);
    out[pos++]=abc.charCodeAt(Math.floor(v/91));
  }
  for (const b of buf) {
    acc |= b << bits;
    bits += 8;
    if (bits>=13) { push(acc & 8191); acc>>>=13; bits-=13; }
  }
  if (bits) push(acc);
  assert.equal(pos,out.length);
  return out.toString('ascii');
}

function packMedia(assets) {
  // 图片、音频、gz 数据已各自编码。只压缩元数据，将长 Base64 改为 13 位块。
  const raw = JSON.stringify(assets), parts = [];
  assert.doesNotMatch(raw,/@@b\d+@@/);
  const meta = raw.replace(/[A-Za-z0-9+/]{128,}={0,2}/g, s => {
    const bytes = Buffer.from(s,'base64');
    if (bytes.toString('base64') !== s) return s;
    parts.push(encode(bytes));
    return '@@b'+(parts.length-1)+'@@';
  });
  return [compressed(meta), ...parts];
}

function packSynth(lib, proc) {
  // 分别定位 stb-vorbis 与 GS peaking_table，不依赖变量名或文件内偏移。
  // 第三方库升级后若不再恰好匹配，退回两份独立压缩的完整脚本。
  const pair = [lib,proc];
  const wasm = lib.match(/[A-Za-z0-9+/=]{10000,}/g);
  const eq = lib.match(/[\d.,e-]{10000,}/g);
  if (wasm?.length !== 1 || eq?.length !== 1 ||
      pair.some(s => /@(?:wasm|eq)@/.test(s) || s.split(wasm[0]).length!==2 || s.split(eq[0]).length!==2))
    return pair.map(compressed);
  const binary = Buffer.from(wasm[0],'base64');
  if (binary.toString('base64')!==wasm[0] || binary.readUInt32LE()!==0x6d736100) return pair.map(compressed);
  return [...pair.map(s => compressed(s.replace(wasm[0],'@wasm@').replace(eq[0],'@eq@'))),
          compressed(binary),compressed(eq[0])];
}

function minify(s,loader='js') {
  const result = esbuild.transformSync(s,{minify:true,charset:'utf8',target:'es2020',legalComments:'inline',loader});
  if (result.warnings.length) throw Error(result.warnings[0].text);
  return result.code;
}

function classicCss(css) {
  // 只剪 98.css 里确定没有用到的整条控件规则。混合选择器、@media 及自定义样式保留。
  const unused = /^(?:input\[type=(?:range|radio|checkbox)\]|\.is-vertical|ul\.tree-view|menu\[role=tablist\]|\.title-bar-controls button\[aria-label=(?:Minimize|Maximize|Restore|Help)\]|select(?:[:{]|$))/;
  return css.split('\n').filter(line => {
    const rule = line.match(/^([^{}]+)\{[^{}]*\}$/);
    return !rule || !rule[1].split(',').every(selector => unused.test(selector.trim()));
  }).join('\n');
}

function compileUI(css, scripts) {
  const style = minify(css.length===1 ? css[0] : classicCss(css[0])+'\n'+css[1], 'css');
  const code = scripts.map(s=>minify(s));
  for(const js of code) new Function(js); // 仅检查语法
  return JSON.stringify([style,code]);
}

function manifest(html) {
  const match=html.match(/<script type="application\/json" id="llk-pack">([^<]+)<\/script>/);
  if (!match || html.split('id="llk-pack"').length!==2) throw Error('资源包缺失或重复');
  const obj=JSON.parse(match[1]);
  if (obj.version!==1 || obj.digest!==hash(JSON.stringify(obj.media))) throw Error('资源包校验失败');
  return obj;
}

async function pack(html) {
  const scripts = Array.from(html.matchAll(/<script>\n([\s\S]*?)<\/script>/g), m=>m[1]);
  const styles = Array.from(html.matchAll(/<style>\n([\s\S]*?)<\/style>/g), m=>m[1]);
  assert.equal(scripts.length,8);
  const touch = html.includes('id="board"');
  assert.equal(styles.length,touch ? 1 : 2);
  const lib=inflate(JSON.parse(scripts[0].match(/window\.__SYNTH_SRC = (.*);/)[1]).gz);
  const proc=inflate(JSON.parse(scripts[1].match(/window\.__SPESSA_PROC = (.*);/)[1]).gz);
  const assets=JSON.parse(scripts[2].match(/window\.ASSETS = (.*);\n/)[1]);
  const edition=scripts[2].match(/window\.__EDITION = "(faithful|enhanced)";/)[0];
  const app=compileUI(styles,scripts.slice(3));
  const media=packMedia(assets);
  const payload={version:1, digest:hash(JSON.stringify(media)), ui:compressed(app), media, synth:packSynth(lib,proc)};
  const header=html.slice(0,html.indexOf('<script>')).replace(/<style>[\s\S]*?<\/style>/g,'')
    .replace(/<!--[\s\S]*?-->/g,'').replace(/\n[ \t]*/g,'\n')
    .replace('<body>',touch ? '<body style="visibility:hidden">' : '<body style="visibility:hidden;background:#008080">');
  const boot=minify(source('packed.js'));
  assert.doesNotMatch(boot,/<\/script/i);
  const license = file => fs.readFileSync(path.join(root,file),'utf8');
  const notices = [license('LICENSE'), 'SpessaSynth Lib and Core (bundled)', license('node_modules/spessasynth_lib/LICENSE')];
  if (!touch) notices.push('98.css (trimmed)', license('node_modules/98.css/LICENSE'));
  const notice = '<!--\n'+notices.join('\n').replace(/--/g,'- -')+'\n-->\n';
  const out=header+notice+'<script type="application/json" id="llk-pack">'+JSON.stringify(payload)+'</script>\n'
    + '<script>\n/*! SpessaSynth Apache-2.0'+(touch ? '' : ' | 98.css')+' */\n'+edition+'\n'+boot+'</script>\n</body></html>\n';
  // 对实际将写盘的结果做回读。不能只检查源数据或估算压缩长度。
  const pkg=manifest(out);
  assert.equal(hash(await reader.source(pkg.ui)),hash(app));
  assert.equal(hash(JSON.stringify(await reader.resources(pkg.media))),hash(JSON.stringify(assets)));
  const restored=await reader.synth(pkg.synth);
  assert.deepEqual(restored.map(hash),[hash(lib),hash(proc)]);
  return out;
}

async function main() {
  const html=fs.readFileSync(0,'utf8').replace(/\r\n/g,'\n');
  if(process.argv[2]==='--assets'){
    const assets=await reader.resources(manifest(html).media);
    process.stdout.write(JSON.stringify(assets));
  } else process.stdout.write(await pack(html));
}
module.exports={reader, manifest, minify, classicCss, encode, packSynth, source, hash};
if (require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});

