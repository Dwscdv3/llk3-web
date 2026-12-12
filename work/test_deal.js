/* 发牌算法回归测试（node work/test_deal.js）
 * 对照 docs 3.10：顺序铺牌 → 13×N 随机对调 → 至少一对可连
 * 期望：图案集合固定、每图 4 张、右下角恒定（原版 off-by-one 怪癖）
 */
const L = require('../web/src/core.js');

function multiset(a) {
  const m = {};
  for (let i = 0; i < a.length; i++) if (a[i]) m[a[i]] = (m[a[i]] || 0) + 1;
  return m;
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

let fail = 0;
function chk(name, cond, extra) {
  if (!cond) { fail++; console.log('FAIL  ' + name + (extra ? '  ' + extra : '')); }
  else console.log('ok    ' + name + (extra ? '  ' + extra : ''));
}

// ---- ① dealSeq：顺序铺牌 ----
chk('dealSeq(84) 前 8 张 = 1,1,1,1,2,2,2,2',
    eq([...L.dealSeq(84).slice(0, 8)], [1, 1, 1, 1, 2, 2, 2, 2]));
chk('dealSeq(84) 末 4 张 = 21,21,21,21',
    eq([...L.dealSeq(84).slice(80)], [21, 21, 21, 21]));
chk('dealSeq(112) 末 4 张 = 28', eq([...L.dealSeq(112).slice(108)], [28, 28, 28, 28]));
chk('dealSeq(144) 末 8 张 = 35..42',
    eq([...L.dealSeq(144).slice(136)], [35, 36, 37, 38, 39, 40, 41, 42]));

// ---- ② 每盘不变式（多跑几盘） ----
const CASES = [
  { name: 'Easy 12x7',  cols: 12, rows: 7,  last: 21, kinds: 21, fam: false },
  { name: 'Normal 14x8', cols: 14, rows: 8, last: 28, kinds: 28, fam: false },
  { name: 'Hard 16x9',  cols: 16, rows: 9,  last: 42, kinds: 34, fam: true }
];
for (const c of CASES) {
  const total = c.cols * c.rows;
  const want = multiset(L.dealSeq(total));
  let bad = 0, badLast = 0, noPair = 0, tries = 0;
  for (let i = 0; i < 300; i++) {
    const g = L.newBoard(c.cols, c.rows);
    if (!eq(multiset(g), want)) bad++;
    if (g[total - 1] !== c.last) badLast++;
    if (!L.firstPair(g, c.cols, c.rows)) noPair++;
    tries++;
  }
  chk(c.name + '：图案多重集不变', bad === 0, bad + '/' + tries + ' 盘不符');
  chk(c.name + '：右下角恒为图案 ' + c.last, badLast === 0, badLast + '/' + tries + ' 盘不符');
  chk(c.name + '：开局必有可消对', noPair === 0, noPair + '/' + tries + ' 盘无解');

  // 类型分组：同型 4 张
  const g = L.newBoard(c.cols, c.rows);
  const byKind = {};
  for (let i = 0; i < total; i++) byKind[L.kindOf(g[i])] = (byKind[L.kindOf(g[i])] || 0) + 1;
  const sizes = Object.values(byKind);
  chk(c.name + '：共 ' + (c.fam ? 36 : c.kinds) + ' 型、每型 4 张',
      sizes.length === (c.fam ? 36 : c.kinds) && sizes.every(s => s === 4),
      '型数=' + sizes.length);
}

// ---- ③ 除右下角外，位置应当随机 ----
{
  const cols = 12, rows = 7, total = cols * rows, N = 400;
  const c0 = {}, cLast = {};
  for (let i = 0; i < N; i++) {
    const g = L.newBoard(cols, rows);
    c0[g[0]] = (c0[g[0]] || 0) + 1;
    cLast[g[total - 1]] = (cLast[g[total - 1]] || 0) + 1;
  }
  chk('左上角(0) 出现过多种图案', Object.keys(c0).length >= 18, Object.keys(c0).length + ' 种');
  chk('右下角只有 1 种图案', Object.keys(cLast).length === 1, Object.keys(cLast).join(','));
}

// ---- ④ 中途洗牌：只动内容、不动空洞，且保证一对 ----
{
  const cols = 12, rows = 7, total = cols * rows;
  let g = L.newBoard(cols, rows);
  // 打掉 40 张，制造空洞
  for (let i = 0; i < 40; i++) g[i * 2] = 0;
  const holes = g.map((v, i) => v ? 0 : 1);
  const before = multiset(g);
  const g2 = L.reshuffle(g, cols, rows);
  chk('洗牌后空洞位置不变', eq(g2.map((v, i) => v ? 0 : 1), holes));
  chk('洗牌后图案多重集不变', eq(multiset(g2), before));
  chk('洗牌后仍有可消对', !!L.firstPair(g2, cols, rows));
}

// docs/原版逻辑.md，挑颜色前状态 0x123456
for (const [key, end, pair] of [['easy',0x16f113,[0,11]], ['normal',0x1f3ea8,[2,8]], ['hard',0xbfb1a2,[1,8]]]) {
  const {cols,rows} = L.DIFF[key];
  L.random.state = 0x123456;
  const tint = L.pickTint(0), g = L.newBoard(cols,rows);
  chk(key + ' 固定状态、颜色、首对', tint === 3 && L.random.state === end && eq(L.firstPair(g,cols,rows),pair));
}
const detour = [0,0,0,0,1,0,0,2,0,0,1,0];
chk('反向点击同列先绕左', eq(L.connect(detour,3,4,10,4).map(p=>[p.x,p.y]), [[2,2],[1,2],[1,4],[2,4]]));
chk('F5 按首列排除两端', eq(L.hintPair([9,9,1,1],4,1,[0,1]),[2,3]) && !L.hintPair([9,9],2,1,[0,1]));

// ---- ⑤ 性能：一次开局要调几次 shuffleOnce（每次 = 13 遍） ----
{
  let worst = 0, sum = 0, N = 200;
  const cols = 16, rows = 9, total = cols * rows;
  const index = L.random.index;
  for (let t = 0; t < N; t++) {
    // 每次有效交换先取 a，再反复取 b。不能用总抽数除二，重抽 b 不产生新交换。
    let first = null, swaps = 0;
    try {
      L.random.index = function (n) {
        const v = index.call(this, n);
        if (first === null) first = v;
        else if (first !== v) { swaps++; first = null; }
        return v;
      };
      L.newBoard(cols, rows);
    } finally { L.random.index = index; }
    const attempts = swaps / (total * 13);
    if (!Number.isInteger(attempts) || !swaps || first !== null) throw new Error('洗牌交换次数异常');
    sum += attempts; if (attempts > worst) worst = attempts;
  }
  console.log('      Hard 开局洗牌轮次：平均 ' + (sum / N).toFixed(2) +
              '，最差 ' + worst.toFixed(2) + '（每轮 13 遍 × 144 对调 = 1872 次）');
  chk('开局洗牌轮次不超过 5 轮', worst <= 5, worst.toFixed(2));
}

// ---- ⑥ 盘面压力测试：不限命、不计时，验证 11 种重排和死局重洗 ----
{
  const SETS = [['Easy', 12, 7], ['Normal', 14, 8], ['Hard', 16, 9]];
  let deadGames = 0, deadTotal = 0, runs = 0;
  for (const [name, cols, rows] of SETS) {
    for (let t = 0; t < 20; t++) {
      let dead = 0, guard = 0, g = L.newBoard(cols, rows);
      for (let level = 0; level < 11; level++) {
        while (L.countLeft(g) > 0) {
          const p = L.firstPair(g, cols, rows);
          if (!p) {                       // 原版：无解 → 扣命换牌
            dead++;
            g = L.reshuffle(g, cols, rows);
            if (++guard > 300) throw new Error(name + ' 死循环');
            continue;
          }
          g[p[0]] = 0; g[p[1]] = 0;
          g = L.reflow(level, g, cols, rows).grid;   // 消除后按本关规则重排
        }
        g = L.newBoard(cols, rows);       // 过关 → 下一关重新发牌
      }
      runs++; deadTotal += dead;
      if (dead) deadGames++;
    }
  }
  chk('20 盘 × 11 关 × 3 难度不限命清盘', runs === 60, runs + ' 盘');
  console.log('      途中出现死局（扣命换牌）的盘数：' + deadGames + '/' + runs +
              '，累计 ' + deadTotal + ' 次');
}

console.log(fail ? '\n有 ' + fail + ' 项不通过' : '\n全部通过');
process.exit(fail ? 1 : 0);