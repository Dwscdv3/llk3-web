/* 连连看 3 —— 核心逻辑（无 DOM 依赖，可在 node 下测试）
 * 规则来源：原版帮助文档 + 反编译得到的常量
 *   Easy   11 关 12x7 200s 生命2 提示4
 *   Normal 11 关 14x8 200s 生命3 提示6
 *   Hard   11 关 16x9 240s 生命4 提示8
 */
(function (root) {
  'use strict';

  // 牌面：42 张素材里有两组「视觉完全相同」的图 —— 索引 34..37 一族、38..41 一族。
  // 原版记录把两件事分开存（docs 3.8.2 / 3.10）：
  //   +2 图案号 = 图集索引（0..41，画图用）
  //   +4 类型   = 配对用；34 张单图各自一型，两族变体各算一型 → 共 36 型
  // 这里 grid 存「图案号 + 1」（1..42，drawTile 直接拿去当图集索引），
  // 类型不另存，比较时用 kindOf() 现算（同型才能消 = 原版比较 +4）。
  var KINDS = 36;

  function kindOf(pic) {                    // pic 是 1 基图案号
    return pic <= 34 ? pic : (pic <= 38 ? 35 : 39);
  }

  var LEVEL_NAMES = ['不變化', '向下', '向左', '上下分離', '左右分離', '上下集中',
                     '左右集中', '上左下右', '左下右上', '向外擴散', '向內集中'];

  var DIFF = {
    easy:   { key: 'easy',   name: 'Easy',   cols: 12, rows: 7, time: 200, lives: 2, hints: 4, pack: 0 },
    normal: { key: 'normal', name: 'Normal', cols: 14, rows: 8, time: 200, lives: 3, hints: 6, pack: 1 },
    hard:   { key: 'hard',   name: 'Hard',   cols: 16, rows: 9, time: 240, lives: 4, hints: 8, pack: 2 }
  };

  // 过关加成系数 —— 反编译 0x4a0cc0 实证：
  //   分数 = 剩余秒数×tMul + 生命×life + (关卡序号+1)×lvl + 提示×hint
  //   系数按关卡分 4 段（字节表 0x4a0f6c = 0,0,0,1,1,1,2,2,2,3,3）
  //   验证：第1关 (0+1)×200=200，第2关 (1+1)×200=400，第7关 (6+1)×400=2800 —— 与帮助文档完全吻合
  var CLEAR_COEF = [
    { t: 1, life: 40,  lvl: 200, hint: 20 },  // 第 1–3 关
    { t: 2, life: 60,  lvl: 300, hint: 30 },  // 第 4–6 关
    { t: 4, life: 80,  lvl: 400, hint: 40 },  // 第 7–9 关
    { t: 8, life: 100, lvl: 500, hint: 50 }   // 第 10–11 关
  ];

  function clearBand(level) { return level <= 2 ? 0 : level <= 5 ? 1 : level <= 8 ? 2 : 3; }

  // 每消除一对的得分：(关卡序号+1) × 10（反编译 0x498fcd imul cx,0xa）
  function pairScore(level) { return (level + 1) * 10; }

  // 每消除一对「退掉」的时间，作用在**已用时间**上（原版 0x498900 单人 / 0x499008 键盘）：
  //   fld 总时; fmul 1000; fsub 10000; fcomp 已用; fsub 4000/2000
  // 0x498900 / 0x49902a：剩余正好 10 秒也退 4 秒，见 tools/kawai_rules.py。
  function timeGain(timeMax, timeUsed) {
    return timeMax * 1000 - timeUsed <= 10000 ? 4000 : 2000;
  }

  // 已用时间（毫秒）→ 剩余秒数（浮点），时间条用这个口径
  function timeLeftSec(timeMax, timeUsed) { return (timeMax * 1000 - timeUsed) / 1000; }

  // 过关分里的「剩余秒」按原版 0x4a0cc0 的算法：总时(秒) − trunc(已用毫秒/1000)。
  // 即不足 1 秒**向上取整**（已用 198.4 秒 → 算 2 秒）；已用为负（白条溢出）时 Math.trunc 与 VB 整除同向。
  function scoreSec(timeMax, timeUsed) { return timeMax - Math.trunc(timeUsed / 1000); }

  // 过关加成（原版 0x4a0cc0，timeSec 传 scoreSec() 的结果）
  // 反汇编 0x4842c5–0x4842f0：过关瞬间先把**关数、生命、提示各自 +1** 写回，再调算分函数；
  // 0x4a0cc0 里关数项是 (传入关数 + 1) × 系数（0x4a0d59 add dx,1; imul dx,0xc8）。
  // level 是 0 基本关序号 → 传入的 1 基关数 = level+1 → 关数项 = (level+1+1)×系数；
  // 生命/提示同理按 +1 后的值算（+1 的实际发放时机在 ui.js nextLevel）。
  function clearBonus(level, timeSec, lives, hints) {
    var c = CLEAR_COEF[clearBand(level)];
    return timeSec * c.t + (lives + 1) * c.life + (level + 2) * c.lvl + (hints + 1) * c.hint;
  }

  // 特殊事件：文案与概率均取自原版（反汇编 0x4a12b0 事件过程）
  // 原版是 Int(Rnd()*100) 后按数值区间分派，11 段刚好铺满 0–99：
  var EVENTS = [
    { p: 2,  text: '哇  ***超級大獎***    送您生命點數 二 點^O^',     effect: { lives: 2 } },
    { p: 3,  text: '~~頭獎~~,送您提示點數 三 點^O^',                  effect: { hints: 3 } },
    { p: 6,  text: '~~二獎~~,送您生命點數 一 點!',                    effect: { lives: 1 } },
    { p: 9,  text: '~~三獎~~,送您分數 2500 點!',                      effect: { score: 2500 } },
    { p: 14, text: '~~普獎~~,送您分數 1000 點!',                      effect: { score: 1000 } },
    { p: 14, text: '不錯喔~~~送您提示點數 二 點!',                    effect: { hints: 2 } },
    { p: 18, text: '~~普獎~~~送您提示點數 一 點!',                    effect: { hints: 1 } },
    { p: 18, text: '~~安慰獎~~,送您時間 七秒!',                       effect: { time: 7 } },
    { p: 6,  text: '喔喔，~~~倒扣時間　七　秒-_-',                    effect: { time: -7 } },
    { p: 8,  text: '喔喔，~~~倒扣提示點數 一 點-_-',                  effect: { hints: -1 } },
    { p: 2,  text: '喔喔，運氣不好喔，~~~倒扣生命點數 一 點>_<',      effect: { lives: -1 } }
  ];

  // 与 tools/kawai_deal.py 共用相同的 Rnd、Randomize 口径。音乐、发牌与事件共用一条序列。
  var faithful = root.__EDITION !== 'enhanced';
  var random = {
    state: 0x50000,
    randomize: function (explicit, seconds) {
      if (seconds == null) {
        var now = new Date();
        seconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000;
      }
      var data = new DataView(new ArrayBuffer(8));
      if (explicit) data.setFloat64(0, Math.fround(seconds));
      else data.setFloat32(0, seconds);
      var x = data.getUint32(0);
      this.state = (this.state & 255) | (((x ^ (x >>> 16)) & 65535) << 8);
    },
    index: function (n) {
      if (!faithful) return Math.floor(Math.random() * n);
      this.state = (0xffc39ec3 - Math.imul(0x2bc03, this.state)) & 0xffffff;
      return Math.floor(this.state * n / 0x1000000);
    }
  };
  if (faithful) {
    random.randomize(false);
    random.firstSong = random.index(17);   // 0x47b54b，浏览器实际起播推迟到首次手势
    random.randomize(true);
  }

  // 特殊事件只在消掉「幸运牌」时触发（Judge 里 0x4985b8 / 0x498631 / 0x4986aa / 0x49871d 四处
  // `cmp word [rec+4], 1 / 7 / 0x15 / 0x20`，且取的是**先点那张**的 +4）。
  // 2026-12-11 实读取证：盘面记录的 +4 类型与 +2 图案号**完全相等且 0 基**
  // （运行中原版同一格打印 type=1 pic=1、type=7 pic=7 …，见 work/probe_event.py），
  // 所以幸运牌就是图案索引 1 / 7 / 21 / 32 = 图集 tile_0_1 / tile_0_7 / tile_2_3 / tile_3_5。
  // grid 里存的是「图案号 + 1」，故 1 基取值是 2 / 8 / 22 / 33。
  var LUCKY_PICS = [1, 7, 21, 32];

  function isLuckyPic(pic) { return LUCKY_PICS.indexOf(pic - 1) >= 0; }

  // ============ 消除后的重排（11 关规则的真正作用点） ============
  // 反汇编 0x4991c0 的关卡分派（关数-1 后 10 路），每次消除后调用：
  //   关2  向下      0x499250      关3  向左      0x499630
  //   关4  上下分離  0x4999e0      关5  左右分離  0x49a0f0
  //   关6  上下集中  0x49ab20      关7  左右集中  0x49b230
  //   关8  上左下右  0x49bc70      关9  左下右上  0x49c350
  //   关10 向外擴散 = 左右分離 + 上下分離（0x49a0f0 → 0x4999e0）
  //   关11 向內集中 = 左右集中 + 上下集中（0x49b230 → 0x49ab20）
  // 以「向下」为例（0x499482 `sub dx, [ebp-0x28]`）：每列非空牌按原顺序重排到
  // rows-n+1..rows，即贴底。其余方向同理，只是贴的边/中线不同。
  // **两条斜向不是同一根轴**（2026-12-11 逐段实读）：关 8 按行分半、在行内左右贴；
  // 关 9 按列分半、在列内上下贴（左半贴底、右半贴顶）—— 见 reflowDiag / reflowDiagCols。

  // 把一段线段（列 c 的 r0..r1，或行 r 的 c0..c1）里的牌按原顺序压到一端
  // align: 'top'/'left' = 贴起点端；'bottom'/'right' = 贴终点端
  function packCol(g, cols, c, r0, r1, align, moves) {
    var vals = [], froms = [], r;
    for (r = r0; r <= r1; r++) {
      var v = g[r * cols + c];
      if (v) { vals.push(v); froms.push(r * cols + c); }
    }
    var n = vals.length;
    if (!n) return;
    var start = align === 'top' ? r0 : r1 - n + 1;
    for (r = r0; r <= r1; r++) g[r * cols + c] = 0;
    for (var k = 0; k < n; k++) {
      var to = (start + k) * cols + c;
      g[to] = vals[k];
      if (moves && froms[k] !== to) moves.push({ from: froms[k], to: to, type: vals[k] });
    }
  }

  function packRow(g, cols, r, c0, c1, align, moves) {
    var vals = [], froms = [], c;
    for (c = c0; c <= c1; c++) {
      var v = g[r * cols + c];
      if (v) { vals.push(v); froms.push(r * cols + c); }
    }
    var n = vals.length;
    if (!n) return;
    var start = align === 'left' ? c0 : c1 - n + 1;
    for (c = c0; c <= c1; c++) g[r * cols + c] = 0;
    for (var k = 0; k < n; k++) {
      var to = r * cols + (start + k);
      g[to] = vals[k];
      if (moves && froms[k] !== to) moves.push({ from: froms[k], to: to, type: vals[k] });
    }
  }

  // 单个方向的归位。vert: 按列（上下方向）；否则按行（左右方向）
  function reflowDir(g, cols, rows, axis, mode, moves) {
    var h = Math.floor(rows / 2), m = Math.floor(cols / 2);
    var r, c;
    if (axis === 'v') {
      if (mode === 'down') { for (c = 0; c < cols; c++) packCol(g, cols, c, 0, rows - 1, 'bottom', moves); }
      else if (mode === 'up') { for (c = 0; c < cols; c++) packCol(g, cols, c, 0, rows - 1, 'top', moves); }
      else if (mode === 'split') {            // 上下分離：上半贴顶，下半贴底
        for (c = 0; c < cols; c++) { packCol(g, cols, c, 0, h - 1, 'top', moves); packCol(g, cols, c, h, rows - 1, 'bottom', moves); }
      } else if (mode === 'center') {         // 上下集中：上半贴中线，下半贴中线
        for (c = 0; c < cols; c++) { packCol(g, cols, c, 0, h - 1, 'bottom', moves); packCol(g, cols, c, h, rows - 1, 'top', moves); }
      }
    } else {
      if (mode === 'left') { for (r = 0; r < rows; r++) packRow(g, cols, r, 0, cols - 1, 'left', moves); }
      else if (mode === 'right') { for (r = 0; r < rows; r++) packRow(g, cols, r, 0, cols - 1, 'right', moves); }
      else if (mode === 'split') {            // 左右分離：左半贴左，右半贴右
        for (r = 0; r < rows; r++) { packRow(g, cols, r, 0, m - 1, 'left', moves); packRow(g, cols, r, m, cols - 1, 'right', moves); }
      } else if (mode === 'center') {         // 左右集中：左半贴中线，右半贴中线
        for (r = 0; r < rows; r++) { packRow(g, cols, r, 0, m - 1, 'right', moves); packRow(g, cols, r, m, cols - 1, 'left', moves); }
      }
    }
  }

  // 斜向：上左下右（关 8）—— 上半区行内贴左、下半区行内贴右（0x49bc70 实读）
  function reflowDiag(g, cols, rows, mode, moves) {
    var h = Math.floor(rows / 2), r;
    var upper = mode === 'downRight' ? 'left' : 'right';   // 上左下右：上半向左
    var lower = mode === 'downRight' ? 'right' : 'left';
    for (r = 0; r < h; r++) packRow(g, cols, r, 0, cols - 1, upper, moves);
    for (r = h; r < rows; r++) packRow(g, cols, r, 0, cols - 1, lower, moves);
  }

  // 左下右上（关 9）—— 按**列**分半：左半区整列贴底、右半区整列贴顶（0x49c350 实读）
  // 与关 8 不是同一根轴：0x49c350 里 `half = [0x4a30c4]/2`（列数的一半），外层循环 1..half 走列、
  // 内层 1..行数 走行，所以移动方向是竖直的；写回时左半区的空位是 `行数 - 计数`（贴底），
  // 右半区是 `1..计数`（贴顶）。
  function reflowDiagCols(g, cols, rows, mode, moves) {
    var m = Math.floor(cols / 2), c;
    var left = mode === 'leftDown' ? 'bottom' : 'top';
    var right = mode === 'leftDown' ? 'top' : 'bottom';
    for (c = 0; c < m; c++) packCol(g, cols, c, 0, rows - 1, left, moves);
    for (c = m; c < cols; c++) packCol(g, cols, c, 0, rows - 1, right, moves);
  }

  // 按关卡执行重排，返回 { grid, moves }
  function reflow(level, grid, cols, rows) {
    var g = Int8Array.from(grid), moves = [];
    switch (level) {
      case 0: break;                                        // 关1 不變化
      case 1: reflowDir(g, cols, rows, 'v', 'down', moves); break;      // 关2 向下
      case 2: reflowDir(g, cols, rows, 'h', 'left', moves); break;      // 关3 向左
      case 3: reflowDir(g, cols, rows, 'v', 'split', moves); break;     // 关4 上下分離
      case 4: reflowDir(g, cols, rows, 'h', 'split', moves); break;     // 关5 左右分離
      case 5: reflowDir(g, cols, rows, 'v', 'center', moves); break;    // 关6 上下集中
      case 6: reflowDir(g, cols, rows, 'h', 'center', moves); break;    // 关7 左右集中
      case 7: reflowDiag(g, cols, rows, 'downRight', moves); break;     // 关8 上左下右（行分半、水平）
      case 8: reflowDiagCols(g, cols, rows, 'leftDown', moves); break;  // 关9 左下右上（列分半、竖直）
      case 9:                                                            // 关10 向外擴散
        reflowDir(g, cols, rows, 'h', 'split', moves);
        reflowDir(g, cols, rows, 'v', 'split', moves);
        break;
      case 10:                                                           // 关11 向內集中
        reflowDir(g, cols, rows, 'h', 'center', moves);
        reflowDir(g, cols, rows, 'v', 'center', moves);
        break;
    }
    return { grid: g, moves: moves };
  }

  // ============ 发牌：完全照原版（docs 3.10，地址为解壳后 VA） ============
  // 原版没有「一次性随机生成」，是「顺序铺满 → 随机对调 → 有解才收工」三段。

  var DEAL_SPLIT = 136;      // 0x88：到这个下标之后改用两族变体图
  var DEAL_OFFSET = 102;     // 0x66：k - 102 得到 34..41
  var SHUFFLE_PASSES = 13;   // 0x494ef7 的 0xc —— 外层 0..12

  // ① 顺序铺牌（0x47e5d0）：k<136 时 图案 = 类型 = k\4；k>=136 时 图案 = k-102、类型 = k\4
  //    所以 Easy(84) 只用图案 0..20、Normal(112) 0..27、Hard(144) 是 0..33 + 34..41
  function dealSeq(total) {
    var a = new Int8Array(total), k, p;
    for (k = 0; k < total; k++) {
      p = k < DEAL_SPLIT ? Math.floor(k / 4) : k - DEAL_OFFSET;
      a[k] = p + 1;                                   // 存 1 基图案号
    }
    return a;
  }

  // ② 洗牌（0x494ba0）：按行优先收起有牌格 → n = count-1 → 13 遍 × total 次随机对调 → 写回
  //    注意 n 用的是 UBound 而不是 count（原版就这样），所以 temp[count-1] 永远抽不到，
  //    满盘时右下角那张牌固定不动 —— 这是原版可观测到的怪癖（docs 3.10 ⑤），照抄。
  function shuffleOnce(grid, cols, rows) {
    var total = cols * rows, vals = [], i, k, pass, a, b, t;
    for (i = 0; i < total; i++) if (grid[i]) vals.push(grid[i]);
    var n = vals.length - 1;
    // 两张活牌时只有一个可抽下标，直接保留盘面，避免原版重试后退出。
    if (n > 1) {
      var retries = 0;
      for (pass = 0; pass < SHUFFLE_PASSES; pass++) {
        for (k = 0; k < total; k++) {
          a = random.index(n); b = random.index(n);
          // 0x494fe2 只重抽 b。异常随机源也不能锁住网页。
          while (faithful && a === b && retries++ < 10002) b = random.index(n);
          if (a !== b) { t = vals[a]; vals[a] = vals[b]; vals[b] = t; }
        }
      }
    }
    var g = new Int8Array(total), m = 0;
    for (i = 0; i < total; i++) if (grid[i]) g[i] = vals[m++];
    return g;
  }

  // ③ 开局（0x47e5d0 的铺牌 + 0x485a30 的「洗到有解」循环）
  function newBoard(cols, rows) {
    return reshuffle(dealSeq(cols * rows), cols, rows);
  }

  // 0x495730，按列、行规范端点，依次试直线、两种直角、内折、外绕。
  // 端点有牌，沿线的其他格（含拐点）必须全部为空。外圈坐标为 0 和 C+1 / R+1。
  function originalPath(grid, cols, rows, a, b) {
    function point(i) { return { x: i % cols + 1, y: Math.floor(i / cols) + 1 }; }
    var A = point(a), B = point(b);
    if (A.x > B.x || (A.x === B.x && A.y > B.y)) { var tmp = A; A = B; B = tmp; }
    var x = A.x, y = A.y, u = B.x, v = B.y, lo = Math.min(y, v), hi = Math.max(y, v);
    function test(points) {
      for (var i = 1; i < points.length; i++) {
        var p = points[i - 1], q = points[i], dx = Math.sign(q.x - p.x), dy = Math.sign(q.y - p.y);
        var c = p.x, r = p.y;
        while (c !== q.x || r !== q.y) {
          c += dx; r += dy;
          if (c === u && r === v) break;
          if (c >= 1 && c <= cols && r >= 1 && r <= rows && grid[(r - 1) * cols + c - 1]) return null;
        }
      }
      return points;
    }
    function column(t) { return test([A, { x: t, y: y }, { x: t, y: v }, B]); }
    function row(t) { return test([A, { x: x, y: t }, { x: u, y: t }, B]); }
    var path, t;
    if (x === u || y === v) {
      path = test([A, B]);
    } else {
      path = test([A, { x: u, y: y }, B]) || test([A, { x: x, y: v }, B]);
      for (t = x + 1; !path && t < u; t++) path = column(t);
      for (t = lo + 1; !path && t < hi; t++) path = row(t);
    }
    if (x !== u) {
      for (t = lo - 1; !path && t >= 0; t--) path = row(t);
      for (t = hi + 1; !path && t <= rows + 1; t++) path = row(t);
    }
    if (y !== v) {
      for (t = x - 1; !path && t >= 0; t--) path = column(t);
      for (t = u + 1; !path && t <= cols + 1; t++) path = column(t);
    }
    return path || null;
  }

  // ---- 连通判定：不超过两次拐弯，可以绕出盘面外一格 ----
  function connect(grid, cols, rows, a, b, asEmpty) {
    if (a === b) return null;
    if (!asEmpty && (kindOf(grid[a]) !== kindOf(grid[b]) || !grid[a])) return null;
    if (faithful && !asEmpty) return originalPath(grid, cols, rows, a, b);
    var W = cols + 2, H = rows + 2;
    function occ(x, y) {
      if (x < 0 || y < 0 || x >= W || y >= H) return true;     // 虚拟边界外不可走
      var r = y - 1, c = x - 1;
      if (r < 0 || c < 0 || r >= rows || c >= cols) return false; // 外圈可走
      var idx = r * cols + c;
      if (asEmpty && (idx === a || idx === b)) return false;
      return grid[idx] !== 0;
    }
    function pt(i) { return { x: (i % cols) + 1, y: Math.floor(i / cols) + 1 }; }
    var s = pt(a), e = pt(b);
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    // BFS 状态：x,y,dir(0..3/-1 起点),turns
    var best = {}, prev = {}, q = [{ x: s.x, y: s.y, d: -1, t: 0, p: -1 }];
    best[s.x + ',' + s.y + ',-1'] = 0;
    var found = null, head = 0;

    while (head < q.length && !found) {
      var cur = q[head];
      var idx = head++;
      for (var k = 0; k < 4; k++) {
        var nx = cur.x + dirs[k][0], ny = cur.y + dirs[k][1];
        if (occ(nx, ny) && !(nx === e.x && ny === e.y)) continue;
        var nt = cur.t + (cur.d === -1 || cur.d === k ? 0 : 1);
        if (nt > 2) continue;
        var key = nx + ',' + ny + ',' + k;
        if (best[key] !== undefined && best[key] <= nt) continue;
        best[key] = nt;
        prev[key] = { from: cur.x + ',' + cur.y + ',' + cur.d, x: nx, y: ny, d: k };
        if (nx === e.x && ny === e.y) { found = key; break; }
        q.push({ x: nx, y: ny, d: k, t: nt });
      }
    }
    if (!found) return null;

    // 回溯路径点，压缩成拐点
    var pts = [{ x: e.x, y: e.y }], key2 = found;
    while (prev[key2]) {
      var p = prev[key2];
      pts.push({ x: p.x, y: p.y });
      key2 = p.from;
      if (p.from === s.x + ',' + s.y + ',-1') break;
    }
    pts.push({ x: s.x, y: s.y });
    pts.reverse();
    var simple = [pts[0]];
    for (var m = 1; m < pts.length - 1; m++) {
      var p0 = simple[simple.length - 1], p1 = pts[m], p2 = pts[m + 1];
      var cross = (p1.x - p0.x) * (p2.y - p1.y) !== (p1.y - p0.y) * (p2.x - p1.x);
      if (cross) simple.push(p1);
    }
    simple.push(pts[pts.length - 1]);
    return simple;
  }

  function firstPair(grid, cols, rows, previous) {
    if (faithful) {
      // 0x495400 / 0x486c87：行优先枚举，不按类型分组。只排除旧提示第一张所在的列。
      var skip = previous ? previous[0] % cols : -1;
      for (var a = 0; a < grid.length; a++) {
        if (!grid[a] || a % cols === skip) continue;
        for (var b = a + 1; b < grid.length; b++) {
          if (grid[b] && b % cols !== skip && connect(grid, cols, rows, a, b)) return [a, b];
        }
      }
      return null;
    }
    var byType = {};
    for (var i = 0; i < grid.length; i++) {
      var v = grid[i];
      if (!v) continue;
      v = kindOf(v);
      (byType[v] = byType[v] || []).push(i);
    }
    for (var t in byType) {
      var list = byType[t];
      for (var x = 0; x < list.length; x++)
        for (var y = x + 1; y < list.length; y++)
          if (connect(grid, cols, rows, list[x], list[y])) return [list[x], list[y]];
    }
    return null;
  }

  // 收集当前所有可消的牌组（提示用）
  function allPairs(grid, cols, rows) {
    var byType = {}, out = [];
    for (var i = 0; i < grid.length; i++) {
      var v = grid[i];
      if (!v) continue;
      v = kindOf(v);
      (byType[v] = byType[v] || []).push(i);
    }
    for (var t in byType) {
      var list = byType[t];
      for (var x = 0; x < list.length; x++)
        for (var y = x + 1; y < list.length; y++)
          if (connect(grid, cols, rows, list[x], list[y])) out.push([list[x], list[y]]);
    }
    return out;
  }

  // 提示：随机取一组，且尽量不重复上一次的提示（V3.0 改进第 5 条）
  function hintPair(grid, cols, rows, avoid) {
    if (faithful) return firstPair(grid, cols, rows, avoid);
    var list = allPairs(grid, cols, rows);
    if (!list.length) return null;
    if (avoid) {
      var pool = list.filter(function (p) {
        return !(p[0] === avoid[0] && p[1] === avoid[1]);
      });
      if (pool.length) list = pool;
    }
    return list[Math.floor(Math.random() * list.length)];
  }

  // 全盘可解校验：按可消顺序一路消完
  function solvable(grid, cols, rows) {
    var g = Int8Array.from(grid);
    var n = countLeft(g);
    while (n > 0) {
      var p = firstPair(g, cols, rows);
      if (!p) return false;
      g[p[0]] = 0; g[p[1]] = 0; n -= 2;
    }
    return true;
  }

  function countLeft(grid) {
    var n = 0;
    for (var i = 0; i < grid.length; i++) if (grid[i]) n++;
    return n;
  }

  // 洗到「至少有一对可连」为止（0x485a30 的 Repeat 循环 + 0x495400 的检查）
  // 原版只保证一对，不保证全盘可解 —— 死局由「扣 1 点生命换牌」兜底，这里不要加更强的保证
  function reshuffle(grid, cols, rows) {
    var g = grid;
    for (var attempt = 0; attempt < 500; attempt++) {
      g = shuffleOnce(g, cols, rows);
      if (!countLeft(g)) return g;
      if (firstPair(g, cols, rows)) return g;
    }
    return g;
  }

  // ---- 局面 ----
  var TINT_COUNT = 6;

  // 每关随机一个主题底色（0..5）。原版素材是 6 色 × 2 亮度，
  // 第 0 行淡色作正常牌底；这里按关抽取，可排除上一关用过的颜色。
  var previousTint = 0;
  function pickTint(exclude) {
    if (faithful) {
      previousTint = ((exclude == null ? previousTint : exclude) + 1 + random.index(5)) % TINT_COUNT;
      return previousTint;
    }
    var t = Math.floor(Math.random() * TINT_COUNT);
    if (exclude != null && t === exclude) t = (t + 1 + Math.floor(Math.random() * 5)) % TINT_COUNT;
    return t;
  }

  function newGame(diffKey) {
    var d = DIFF[diffKey] || DIFF.easy;
    var g = {
      diff: d, level: 0, cols: d.cols, rows: d.rows,
      // timeUsed = 本关已用时间（毫秒，从 0 累加，与原版 0x4a3148 同口径）
      grid: null, lives: d.lives, hints: d.hints, timeUsed: 0, timeMax: d.time,
      score: 0, selected: null, hintPair: null, lastHint: null, state: 'playing',
      tint: pickTint(null), cleared: 0, events: []
    };
    g.grid = newBoard(d.cols, d.rows);
    return g;
  }

  var api = {
    random: random, TYPES: 42, KINDS: KINDS, kindOf: kindOf, TINT_COUNT: TINT_COUNT, pickTint: pickTint, LEVEL_NAMES: LEVEL_NAMES, DIFF: DIFF, EVENTS: EVENTS,
    LUCKY_PICS: LUCKY_PICS, isLuckyPic: isLuckyPic,
    CLEAR_COEF: CLEAR_COEF, clearBand: clearBand,
    newGame: newGame, newBoard: newBoard, dealSeq: dealSeq, shuffleOnce: shuffleOnce,
    connect: connect, firstPair: firstPair,
    allPairs: allPairs, hintPair: hintPair, pairScore: pairScore, timeGain: timeGain, timeLeftSec: timeLeftSec,
    scoreSec: scoreSec, clearBonus: clearBonus, reflow: reflow,
    reshuffle: reshuffle, countLeft: countLeft, solvable: solvable
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LLK = api;
})(typeof window !== 'undefined' ? window : global);
