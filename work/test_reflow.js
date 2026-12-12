// 消除后重排（11 关规则）回归：node work/test_reflow.js
// 期望值全部来自反汇编实读（地址见 docs 2.3 / 3.7），不是「按名字猜」：
//   关2 向下      0x499250   每列贴底、保序
//   关3 向左      0x499630   每行贴左、保序
//   关4 上下分離  0x4999e0   half=行/2：上半贴顶、下半贴底（下半用 行数-half 起算）
//   关5 左右分離  0x49a0f0   half=列/2：左半贴左、右半贴右
//   关6 上下集中  0x49ab20   half=行/2：上半贴「上半区的底」（贴中线）、下半贴「下半区的顶」
//   关7 左右集中  0x49b230   左半贴中线（右压）、右半贴中线（左压）
//   关8 上左下右  0x49bc70   按**行**分半：上半行内贴左、下半行内贴右
//   关9 左下右上  0x49c350   按**列**分半：左半列内贴底、右半列内贴顶
//   关10 = 关5 + 关4；关11 = 关7 + 关6
const L = require('../web/src/core.js');

let fails = 0;
function eq(a, b, msg) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + msg + (ok ? '' : '\n        得到 ' + JSON.stringify(a) + '\n        期望 ' + JSON.stringify(b)));
}

// 一张稀疏盘：偶数格有牌、奇数格空，方便看出贴哪一端
function sparse(cols, rows) {
  const g = new Array(cols * rows).fill(0);
  let id = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if ((c + r) % 2 === 0) g[r * cols + c] = ++id;
  return g;
}
function col(g, cols, rows, c) { const o = []; for (let r = 0; r < rows; r++) o.push(g[r * cols + c]); return o; }
function row(g, cols, r) { return g.slice(r * cols, r * cols + cols); }
function nonZero(a) { return a.filter(v => v !== 0); }

// 断言：把 src 压到目标段 [from..to]（按 align 端），顺序保持
function packedRow(source, g, cols, r, from, to, align) {
  const fromSource = row(source, cols, r).slice(from, to + 1);
  const seg = row(g, cols, r).slice(from, to + 1);
  const vals = nonZero(fromSource);
  const zeros = seg.length - vals.length;
  return align === 'left'
    ? seg.slice(0, vals.length).every((v, i) => v === vals[i]) && seg.slice(vals.length).every(v => v === 0)
    : seg.slice(seg.length - vals.length).every((v, i) => v === vals[i]) && seg.slice(0, zeros).every(v => v === 0);
}
function packedCol(source, g, cols, rows, c, from, to, align) {
  const fromSource = col(source, cols, rows, c).slice(from, to + 1);
  const seg = col(g, cols, rows, c).slice(from, to + 1);
  const vals = nonZero(fromSource);
  const zeros = seg.length - vals.length;
  return align === 'top'
    ? seg.slice(0, vals.length).every((v, i) => v === vals[i]) && seg.slice(vals.length).every(v => v === 0)
    : seg.slice(seg.length - vals.length).every((v, i) => v === vals[i]) && seg.slice(0, zeros).every(v => v === 0);
}

// 三种难度都跑一遍（Easy 12×7、Normal 14×8、Hard 16×9 —— Easy 与 Hard 行数是奇数）
[[12, 7], [14, 8], [16, 9]].forEach(([cols, rows]) => {
  const h = Math.floor(rows / 2), m = Math.floor(cols / 2);
  const tag = cols + 'x' + rows;
  const base = sparse(cols, rows);
  const original = base.slice();
  const run = lv => {
    const out = L.reflow(lv, base, cols, rows).grid;
    const sorted = a => Array.from(a).sort((a, b) => a - b);
    eq(base, original, tag + ' 关' + (lv+1) + ' 输入未改');
    eq(sorted(out), sorted(original), tag + ' 关' + (lv+1) + ' 牌数及身份');
    return out;
  };
  eq(Array.from(run(0)), original, tag + ' 关1 不变');

  // 关2 向下
  let g = run(1);
  eq(Array.from({ length: cols }, (_, c) => packedCol(base, g, cols, rows, c, 0, rows - 1, 'bottom')).every(Boolean), true, tag + ' 关2 每列贴底保序');

  // 关3 向左
  g = run(2);
  eq(Array.from({ length: rows }, (_, r) => packedRow(base, g, cols, r, 0, cols - 1, 'left')).every(Boolean), true, tag + ' 关3 每行贴左保序');

  // 关4 上下分離
  g = run(3);
  eq(Array.from({ length: cols }, (_, c) => packedCol(base, g, cols, rows, c, 0, h - 1, 'top') && packedCol(base, g, cols, rows, c, h, rows - 1, 'bottom')).every(Boolean), true, tag + ' 关4 上半贴顶/下半贴底');

  // 关5 左右分離
  g = run(4);
  eq(Array.from({ length: rows }, (_, r) => packedRow(base, g, cols, r, 0, m - 1, 'left') && packedRow(base, g, cols, r, m, cols - 1, 'right')).every(Boolean), true, tag + ' 关5 左半贴左/右半贴右');

  // 关6 上下集中
  g = run(5);
  eq(Array.from({ length: cols }, (_, c) => packedCol(base, g, cols, rows, c, 0, h - 1, 'bottom') && packedCol(base, g, cols, rows, c, h, rows - 1, 'top')).every(Boolean), true, tag + ' 关6 上半贴中线/下半贴中线');

  // 关7 左右集中
  g = run(6);
  eq(Array.from({ length: rows }, (_, r) => packedRow(base, g, cols, r, 0, m - 1, 'right') && packedRow(base, g, cols, r, m, cols - 1, 'left')).every(Boolean), true, tag + ' 关7 左半贴中线/右半贴中线');

  // 关8 上左下右（行分半、行内左右）
  g = run(7);
  eq(Array.from({ length: rows }, (_, r) => packedRow(base, g, cols, r, 0, cols - 1, r < h ? 'left' : 'right')).every(Boolean), true, tag + ' 关8 上半行贴左/下半行贴右');

  // 关9 左下右上（列分半、列内上下）
  g = run(8);
  eq(Array.from({ length: cols }, (_, c) => packedCol(base, g, cols, rows, c, 0, rows - 1, c < m ? 'bottom' : 'top')).every(Boolean), true, tag + ' 关9 左半列贴底/右半列贴顶');

  // 关9 必须是「按列」而不是「按行」：行数≠列数时两者结果不同，拿一个反例卡住
  const g9 = run(8);
  const wrongAxis = (() => {                       // 按行分半的错误实现
    const t = L.reflow(7, base, cols, rows).grid;  // 借用关8 的形状做对照即可
    return t;
  })();
  eq(JSON.stringify(g9) === JSON.stringify(wrongAxis), false, tag + ' 关9 与关8 不是同一根轴（结果必须不同）');

  // 关10 / 关11 = 组合
  const g10 = run(9);
  const step10 = L.reflow(3, L.reflow(4, base, cols, rows).grid, cols, rows).grid;
  eq(g10.every((v, i) => v === step10[i]), true, tag + ' 关10 = 先左右分離再上下分離');
  const g11 = run(10);
  const step11 = L.reflow(5, L.reflow(6, base, cols, rows).grid, cols, rows).grid;
  eq(g11.every((v, i) => v === step11[i]), true, tag + ' 关11 = 先左右集中再上下集中');
});

// 手算小盘，不调用另一关的 reflow 产生期望。
const sample = [0,1,0,0, 2,3,4,0, 0,0,0,5, 6,0,0,0];
eq([...L.reflow(9,sample,4,4).grid], [1,3,0,4, 2,0,0,0, 0,0,0,0, 6,0,0,5], '关10 手算');
eq([...L.reflow(10,sample,4,4).grid], [0,1,0,0, 2,3,4,0, 0,6,5,0, 0,0,0,0], '关11 手算');

console.log(fails ? ('\n失败 ' + fails + ' 项') : '\n全部通过');
process.exit(fails ? 1 : 0);
