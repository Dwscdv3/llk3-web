/* 连连看 3 —— 界面与玩法（Canvas 640x480，还原原版 HUD 排版）
 * 依赖 core.js 暴露的 window.LLK
 */
(function () {
  'use strict';

  var A = window.ASSETS, L = window.LLK;
  var cv = document.getElementById('cv'), ctx = cv.getContext('2d');
  var W = 768, H = 600;   // 原版客户区实测 768×600（截图 g1.png），1:1 像素
  var TILE_W = 40, TILE_H = 50;

  // ---------- 资源 ----------
  function img(src) { var i = new Image(); i.src = src; return i; }
  var IMG_TILES = img(A.tiles);
  var IMG_FRAMES = img(A.frames);
  var IMG_TITLE = img(A.title);
  var IMG_PAUSE = img(A.pause);
  var IMG_CPS = img(A.cpsline);
  // 生命图标不再从截图抠，改用样张里原版的 (0,25) 单元格，见 HUDM['life']
  // 原版 HUD 的位图字模（数字/标签/关卡名/时间条渐变），来自 options_panel.jpg，
  // 尺寸与游戏内 1:1，所以直接按像素贴，不用 canvas 文字
  var IMG_HUD = img(A.hud);
  var HUDM = A.hudMeta || {};
  var BGS = {};
  Object.keys(A.bg).forEach(function (k) { BGS[k] = img(A.bg[k]); });
  var SFX = {};
  Object.keys(A.sfx).forEach(function (k) { var a = new Audio(A.sfx[k]); a.preload = 'auto'; SFX[k] = a; });

  var soundOn = true;
  // 系统 ding 用原件自己的振幅：Win98 的 DING.wav 峰值只有 19%（Win10 那版更低，仅 2%），
  // 再压到 0.55 就会比原系统小一半，所以它按 1.0 放，其余音效仍是 0.55
  var SFX_VOL = { ding: 1 };
  function sfx(k) {
    if (!soundOn || !SFX[k]) return;
    try { var a = SFX[k].cloneNode(); a.volume = SFX_VOL[k] || 0.55; a.play(); } catch (e) {}
  }

  // ---------- 背景音乐 ----------
  // 原版：Form_Load 里 Randomize 后 Int(Rnd*17+101) 选一首，MCI "play" 播一遍；
  // 定时器轮询 "status MyMidi mode"，stopped 就 close 再随机换下一首 —— 随机轮播。
  // 浏览器这边交给 music.js（SpessaSynth + gm.dls 波表）。
  var Music = window.Music || {
    play: function () {}, stop: function () {}, pause: function () {}, resume: function () {},
    setEnabled: function () {}, isEnabled: function () { return false; },
    isReady: function () { return false; }, state: function () { return 'failed'; },
    error: function () { return null; }, init: function () {}, currentSong: function () { return ''; }
  };
  // 浏览器要求用户手势后才能建 AudioContext / 出声：第一次按下就把合成器和波表装上并起播。
  // 原版 Form_Load 一跑就 play MyMidi（标题页也有音乐），所以这里不等「开始游戏」。
  document.addEventListener('pointerdown', function warm() {
    document.removeEventListener('pointerdown', warm, true);
    if (scene !== 'paused' || !FEATURES.pauseMusic) Music.play();
  }, true);

  // ---------- 存档 ----------
  var SAVE_KEY = 'llk3web.save.v1';
  var h = (location.hash || '').slice(1);
  var demo = /^(auto|clear|pause|reflow|fx|sel|hint|hintsel)$/.test(h);
  var save = { cleared: {}, scores: [] }, memoryOnly = false, unreadable = false;
  var autoTimer = null;
  function stopDemo() {
    if (autoTimer !== null) clearInterval(autoTimer);
    autoTimer = null;
  }
  function loadSave() {
    if (demo) return;
    try {
      var raw = localStorage.getItem(SAVE_KEY);
      if (raw === null) return;
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('存档格式错误');
      var keys = Object.keys(L.DIFF);
      keys.forEach(function (key) {
        if (data.cleared && data.cleared[key] === true) save.cleared[key] = true;
      });
      if (!Array.isArray(data.scores)) throw new Error('成绩格式错误');
      save.scores = data.scores.filter(function (s) {
        return s && typeof s.name === 'string' && Number.isFinite(s.score) && s.score >= 0 &&
          keys.some(function (key) { return s.diff === L.DIFF[key].name; });
      }).sort(function (a, b) { return b.score - a.score; });
      if (save.scores.length !== data.scores.length) unreadable = memoryOnly = true;
    } catch (e) { unreadable = memoryOnly = true; }
  }
  loadSave();
  function persist() {
    if (demo || unreadable) return;
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); memoryOnly = false; }
    catch (e) { memoryOnly = true; }
  }
  // 难度是否可选：默认全开（见 FEATURES.unlockAllDifficulties）；关掉该开关就回到
  // 原版的顺序解锁 —— 破过这一档才可选。菜单置灰与 startGame 的门共用这一处判断。
  function diffUnlocked(key) { return FEATURES.unlockAllDifficulties || !!save.cleared[key]; }

  // ---------- 状态 ----------
  var G = null;            // 当前局面
  var scene = 'title';     // title | playing | paused | dialog
  // 暂停中点过「提示 / 重新洗牌」后盘面被重画出来（原版的 bug，忠实版照抄）：暂停图不再盖住棋盘
  var pauseRevealed = false;
  var pending = null;      // {a,b,type,pts,t0} 已成立但还没消失的一对（先画线，再连牌一起消失）
  // 消除后的重排**没有位移动画**：原版 0x4991c0 只搬格子数据，下一帧就按新位置重绘，
  // 所以这里不插过渡，牌立即落到新格子上（见 commitClear）。

  // ---------- 版本开关 ----------
  // tools/build_web.py --edition 构建时注入 window.__EDITION：
  //   faithful（默认）= 忠实还原，逐项对齐原版实测行为
  //   enhanced        = 修掉原版的显示瑕疵；玩法级增强以后在这里挂开关
  var EDITION = (typeof window !== 'undefined' && window.__EDITION) === 'enhanced'
    ? 'enhanced' : 'faithful';
  var FEATURES = {
    // 原版画线画布的上沿压在「最外圈走廊中线」上（= 第一排格子中心再上半个格高），
    // 所以贴着最上排走的横段会被裁掉上半：6px 只剩靠里的 3px。忠实版照做。
    lineClipTop: EDITION === 'faithful',
    // 判别成立 → 画线 → 等这么久 → 连线与两张牌同一帧消失。
    // 实测原版：鼠标抬起后约 18ms 线出现，再过 80~90ms 两格 state 同一瞬间归零
    //（抖动 ±15ms，正好是 VB6 定时器 15.6ms 的量化步长）。
    clearHold: 100,
    // 原版暂停菜单只停计时器，不动音乐（全代码没有 "pause MyMidi" 这条 MCI 命令）。
    // 忠实版照做（音乐继续），增强版暂停时把音乐也停住。
    pauseMusic: EDITION === 'enhanced',
    // 特殊事件「幸运牌」的编号口径：
    //   忠实版 = 原版 +4 类型（= 0 基图案号，实测 type==pic）→ 图案 1/7/21/32，1 基即 2/8/22/33
    //   增强版 = 早期移植版的 36 类合并编号（kindOf(1 基图案号) 直接比 1/7/21/32），与图案号差 1 号
    // 增强版这套是「当前触发方式」的归档，别再改它，否则老玩家的手感和以前不一致。
    eventKindNumbering: EDITION === 'enhanced',
    // 事件讯息：忠实版按原版实测（居中、新細明體 22px、浅绿 #C0FFC0、无描边、约 4.2s 整条消失）；
    // 增强版沿用早期那套（黄字黑描边、淡出）。
    faithfulMsg: EDITION === 'faithful',
    // 提示高亮的存活口径：
    //   忠实版 = 原版：Judge 一旦被触发（点了第二张不同的牌）就 ClearSel(3) 把提示一起清掉，
    //            不论这一对是消掉、类型不同还是路径不通。
    //   增强版 = 提示一直亮着，直到被提示的那一对真的被消掉（期间重排会跟着挪位置）。
    hintPersist: EDITION === 'enhanced',
    // 生命点数为 0 时的「重新洗牌」：
    //   忠实版 = 原版 0x485a30：照样扣，扣成 -1 就 401 + 殘局「已無牌可消除，遊戲結束。」（可用来自杀）
    //   增强版 = 用户 2026-12-11 口径：把这一项直接置灰，点了也不生效
    shuffleLockedAtZero: EDITION === 'enhanced',
    // 已经没有洗牌次数（生命 0）时再按「重新洗牌」的音效（2026-12-11 用户口径，有意偏离原版）：
    //   不再播 402（洗牌声），直接进殘局；忠实版连 401（结束声）也不播 —— 整段静音。
    //   原版 0x485a30 是 402 打完再打 401（`0x485ae6` 那一处），这里按用户要求砍掉。
    shuffleDeathSfx: EDITION === 'enhanced',
    // 暂停时「提示 / 重新洗牌」两项是否仍然可用：
    //   忠实版 = 原版实测的 bug：这两项**没有**跟着暂停置灰，暂停中点下去照常扣次数 / 洗牌，
    //            并把盘面重画出来（暂停图被牌面盖掉），但棋盘点击仍被暂停挡住，得等 F7 恢复
    //   增强版 = 暂停时把这两项置灰（保持现状）
    pauseMenuActions: EDITION === 'faithful',
    // 「倒扣時間」的音效：
    //   忠实版 = 原版：与安慰獎同为 207（0x4a1795 那一段不覆写 id）
    //   增强版 = 用户 2026-12-11 定：加 7 秒用 207 亮音、扣 7 秒用 208 打雷，
    //            让奖励/惩罚在听觉上分得开（这是增强版有意的偏离，不是 bug）
    penaltyTimeSfx208: EDITION === 'enhanced',
    // 难度解锁：原版是顺序解锁（先破 Easy 才能玩 Normal，再破 Normal 才能玩 Hard）。
    // 用户 2026-12-11 口径：三档默认全开，主界面就能直接选 Normal / Hard。
    // 只影响「能不能开始」这一道门（菜单置灰 + F1~F3）；通关记档 save.cleared 照旧写，
    // 破关文案也照旧，随时把这个开关改回 false 就恢复原版的顺序解锁。
    unlockAllDifficulties: true
  };
  var CLEAR_HOLD = FEATURES.clearHold;
  var last = 0;

  // ---------- 排版 ----------
  // 盘面按 1:1 逻辑像素绘制（与原版一致），只做整体居中，绝不小数缩放，
  // 否则每格 40×50 的 1px 边框会落在小数像素上，拼起来必然错位。
  //
  // 盘面原点 —— 以基准图 run/orig_clientarea_easy.png（原版客户区，Easy 12 列）实测为准：
  //   竖框线 x = 141, 181, 221 …（节距 40），横框线 y = 95, 145, 195 …（节距 50）
  //   141 = (768 − (12×40 + 6)) / 2  ⇒ 可见盘面宽 = 列数×40 + 牌框右侧面 6px，整体居中
  // 反编译那边曾推出「padX + 3 + 40 = 144」，多算了 3px（把右侧面当成了两端描边），
  // 实测已纠正：格子原点就是盘面矩形左缘，不再有额外 +3。
  var BOARD_SIDE = 6;     // 牌框素材 46 − 格宽 40 = 右侧面 6px
  function boardOrigin(cols) {
    return Math.round((W - (cols * TILE_W + BOARD_SIDE)) / 2);
  }
  function geom() {
    var cols = G ? G.cols : 12, rows = G ? G.rows : 7;
    var bw = cols * TILE_W, bh = rows * TILE_H;
    // y=95：基准图实测第一条横框线在 y=95（旧值 92 偏上 3px）
    return { s: 1, bw: bw, bh: bh, x: boardOrigin(cols), y: 95 };
  }

  function cellRect(g, idx) {
    var c = idx % G.cols, r = Math.floor(idx / G.cols);
    return { x: g.x + c * TILE_W * g.s, y: g.y + r * TILE_H * g.s,
             w: TILE_W * g.s, h: TILE_H * g.s, c: c, r: r };
  }

  // ---------- 绘制 ----------
  // 原版背景不是铺满窗口：是一块 573×405 的区域（客户区 x98..670、y97..501），四周纯黑。
  // 基准图 run/orig_clientarea_easy.png 实测：MAIN0_s0（600×403）的像素从 (98,97) 开始
  // 1:1 贴入，右侧在 x=671 被硬裁掉（源图还有内容，画面上是纯黑）。
  // 反编译 0x480d48..0x480d78 只有一次 BitBlt(dest(0,0), 尺寸=源图 ScaleWidth/Height,
  // 源 (1000,1000), SRCCOPY)；全程序 StretchBlt 从未被调用 —— 所以**锚点就是左上角，
  // 不缩放、不居中**：图比区小就缩在左上角，比区大就从右边/下边裁掉。
  var BG = { x: 98, y: 97, w: 573, h: 405 };
  // 标题页：640×480 的标题图 1:1 贴在 (64,70)（原版基准图 run/scene_title.png 实测，残差 1.05）；
  // 底部那行 CHEN PROGRAM STUDY 不属于标题图，是程序另贴的一层（字形与字模条同形），
  // 位置 (243,546)，尺寸 280×24，按 additive 叠加。
  var TITLE_X = 64, TITLE_Y = 70, CPS_X = 243, CPS_Y = 546;
  // 暂停页：350×350 的暂停图 1:1 贴在 (209,95)（run/scene_pause2.png 实测，相关系数 0.99994）
  var PAUSE_X = 209, PAUSE_Y = 95;

  // 背景图包按难度取：原版文件名 = "main" & Str(难度值) & ".d4s"
  //   0x49d13d..0x49d17c：__vbaStrCat 拼 "main" + __vbaStrI2([ebp+8]) + ".d4s"，
  //   实参是 VarPtr([0x4a31b4])（调用点 0x47edbb/0x47edc0）；难度值写入
  //   0x48af8d=0(easy) / 0x48afb6=1(normal) / 0x48afdf=2(hard)
  // ⇒ Easy=MAIN0、Normal=MAIN1、Hard=MAIN2。
  // MAIN2.D4S 与 MAIN0.D4S 逐字节相同（459 536 B，SHA256 一致），内嵌只留 MAIN0_* / MAIN1_*：
  // 所以 Easy 与 Hard 同一套 11 张图，Normal 单独一套。
  function bgName() {
    var pack = (G && G.diff && G.diff.pack === 1) ? 1 : 0;
    var lv = G ? G.level : 0;
    return 'MAIN' + pack + '_s' + lv;
  }
  function drawBg(name) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    var im = BGS[name];
    if (im && im.complete && im.width) {
      // 1:1 原始像素、左上角锚定，超出区域的部分裁掉（原版就是 BitBlt 一次，不缩放）
      ctx.save();
      ctx.beginPath();
      ctx.rect(BG.x, BG.y, BG.w, BG.h);
      ctx.clip();
      ctx.drawImage(im, BG.x, BG.y);
      ctx.restore();
    }
  }

  function drawBoard() {
    var g = geom();
    // 原版盘面没有外发光：基准图里 x=141 框线左边紧邻的就是背景照片，没有任何光晕。
    // 这里原本画过 3px 蓝色发光圆角框，已按实测删除。

    // 每张牌的底色块 = 6 色 × 2 行：
    //   行 0 淡色（正常），行 1 饱和色（高亮）。
    // 反编译 0x480e30 的四条分支只差「色列」与「色行」两个参数：
    //   不选中        → 列 = 本关主题色 [0x4a314c]，行 = 0（y=500）
    //   鼠标选中的牌  → 列 = 主题色，               行 = 1（y=556）  ← 同色相更艳
    //   键盘/第二玩家 → 列 = 主题色+1 mod 6 [0x4a3170]，行 = 1
    //   提示的一对    → 列 = 主题色+2 mod 6 [0x4a31a8]，行 = 1      ← 换了色相
    // 叠加顺序 = 优先级：先铺提示色，再盖选中色。
    // 于是「提示的牌被选中」时显示主题色饱和版；再点一次取消选中，底色落回提示色。
    var hi = {};   // idx → [列, 行]
    if (G.hintPair) {
      var hc = (G.tint + 2) % L.TINT_COUNT;
      hi[G.hintPair[0]] = [hc, 1];
      hi[G.hintPair[1]] = [hc, 1];
    }
    if (G.selected !== null) hi[G.selected] = [G.tint, 1];

    // 一律按当前格子位置画：重排已经直接改好 G.grid，不存在「旧格 → 新格」的中间态
    for (var i = 0; i < G.grid.length; i++) {
      var v = G.grid[i];
      if (!v) continue;
      var f = hi[i] || null;
      drawTile(v, cellRect(g, i), f ? f[0] : G.tint, f ? f[1] : 0);
    }
    // 原版消除后重排是**瞬间到位**（0x4991c0 只改格子数据，下一帧照新位置重绘），
    // 这里原本有一段 170ms 的 easeOutCubic 滑移，已按原版删除。
    // 原版消除也没有任何「光圈/闪光」：两格状态写 0 之后直接重绘，牌与背景一起消失。
    // 这里原本有一个 220ms 的白色扩散圆环，已删除。
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 牌 = 色块底 + 图案。色块取自原版 frame 素材（6 色 × 2 行，46×56）。
  // 素材结构：正面 40×50（x=0 深紫描边、x=38/39 亮白高光），
  // 右侧 x=40..45 是侧面、底部 y=50..55 也是侧面，两处缺角透明。
  // 反面编译：0x480e30 的 BitBlt 源矩形就是 46×56，dest 落在格子左上角，
  // 侧面超出格子右缘/下缘 6px；按「从左到右、从上到下」绘制，
  // 右邻与下邻的正面会自然盖住溢出的侧面 —— 只有最右列/最下行露出来，与原版一致。
  var FRAME_W = 46, FRAME_H = 56;
  function drawTile(type, rc, tint, frameRow) {
    var t = (tint == null) ? (G ? G.tint : 2) : tint;
    var fr = frameRow || 0;
    ctx.imageSmoothingEnabled = false;
    var fw = rc.w * FRAME_W / TILE_W;
    ctx.drawImage(IMG_FRAMES, t * FRAME_W, fr * FRAME_H, FRAME_W, FRAME_H,
                  rc.x, rc.y, fw, rc.h * FRAME_H / TILE_H);
    if (type) {
      var idx = type - 1;
      var sx = (idx % 9) * TILE_W, sy = Math.floor(idx / 9) * TILE_H;
      ctx.drawImage(IMG_TILES, sx, sy, TILE_W, TILE_H, rc.x, rc.y, rc.w, rc.h);
    }
  }

  // 消除连线 —— 原版确实画线，是三层同心描边（实测横截面，1x 下共 6px）：
  //   白 #FFFFFF 6px → 红 #FF0000 4px → 黄 #FFFF00 2px
  // 平头端点、直角拐弯；线压在牌块上面，从走廊一路画到格子中心，末端盖在牌面上。
  var LINE_LAYERS = [
    { w: 6, color: '#ffffff' },
    { w: 4, color: '#ff0000' },
    { w: 2, color: '#ffff00' }
  ];
  function drawLine() {
    if (!pending) return;
    var g = geom();
    ctx.save();
    if (FEATURES.lineClipTop) {
      // 上沿 = 最外圈走廊中线 = 第一排格子中心 - 半个格高
      ctx.beginPath();
      ctx.rect(0, g.y - TILE_H * g.s / 2, W, H);
      ctx.clip();
    }
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    LINE_LAYERS.forEach(function (ly) {
      ctx.strokeStyle = ly.color;
      ctx.lineWidth = ly.w * g.s;
      ctx.beginPath();
      pending.pts.forEach(function (p, i) {
        // 路径点用 1..cols / 1..rows 的网格坐标（外圈为 0 / cols+1），
        // 减 0.5 即落到格子中心线；坐标是整数，偶数线宽正好压成整像素不虚。
        var x = g.x + (p.x - 0.5) * TILE_W * g.s;
        var y = g.y + (p.y - 0.5) * TILE_H * g.s;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
    ctx.restore();
  }

  function heart(x, y, s, color) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(s / 16, s / 16);
    ctx.beginPath();
    ctx.moveTo(8, 14);
    ctx.bezierCurveTo(-2, 6, 1, 0, 8, 4);
    ctx.bezierCurveTo(15, 0, 18, 6, 8, 14);
    ctx.closePath();
    ctx.fillStyle = color; ctx.fill();
    ctx.restore();
  }

  // HUD 布局 —— 全部取自基准图 run/orig_clientarea_easy.png 的实测贴图点（内容左上角）：
  //   Class(1,2)  Easy(72,6)  Lv(140,4)  Lv数字(203,3)  关卡名(262,3)  分数右端 696/y18
  //   生命星(15,30) 生命数字(43,33) Hint(140,33) Hint数字(202,33)
  //   时间条外框 x257..560 / y33..51，渐变条 (259,34) 300×16
  // 反编译给出的 dst(0,0)/(70,3)/(140,0)/(140,30)/(15,30) 是「位图单元格原点」，
  // 单元格里的墨迹还各有 1~4px 偏移，实测贴图点已经把这些偏移并进去了。
  var HUD = {
    clsX: 1, clsY: 2,
    lvX: 140, lvY: 4,
    lvNumX: 203, lvNumY: 3,
    nameX: 262, nameY: 3,
    scoreRX: 696, scoreY: 18,
    lifeX: 15, lifeY: 30,
    lifeNumX: 43, lifeNumY: 33,
    hintX: 140, hintY: 33,
    hintNumX: 202, hintNumY: 33,
    barX: 257, barY: 33, barW: 304, barH: 19,
    fillX: 259, fillY: 34, fillW: 300, fillH: 16
  };

  // 难度名的贴图点（内容左上角）—— 三档在原版里各自落位，不能共用：
  //   Easy (72,6) / Normal (64,3) / Hard (71,3)
  // 实测来源 run/orig_clientarea_easy.png / _normal.png / _hard.png（原版 Advance=3 直接开对应难度，
  // PrintWindow 抓客户区，Class 位置三张一致用来对基准）。样张里三个词共用一条基准线，
  // 但墨迹顶端 Normal/Hard 比 Easy 高 3px、宽度差到 2 倍，按 Easy 的锚点硬贴就会整体偏右下。
  var DIFF_DST = { easy: [72, 6], normal: [64, 3], hard: [71, 3] };

  // 数字字模的宽度（与 options_panel.jpg 实测一致，是比例字体）
  var DIGIT_W = { '0': 10, '1': 7, '2': 9, '3': 10, '4': 11, '5': 10,
                  '6': 10, '7': 8, '8': 10, '9': 10, ':': 4 };

  // x/y 传「内容左上角」的客户区坐标。图集里每块都已按内容紧裁，
  // 所以直接贴到 (x,y) 即可；trim 偏移 ox/oy 只在需要还原单元格坐标时才用得上。
  // （旧实现写成 x − ox，方向是反的，等于把偏移当成了负的，会整体偏 1~4px。）
  function hudPiece(name, x, y, clipW) {
    var m = HUDM[name];
    if (!m || !IMG_HUD.complete || !IMG_HUD.width) return 0;
    var w = (clipW == null) ? m.w : clipW;
    ctx.drawImage(IMG_HUD, m.x, m.y, w, m.h, x, y, w, m.h);
    return m.w;
  }

  function numWidth(str) {
    var w = 0;
    for (var i = 0; i < str.length; i++) w += (DIGIT_W[str[i]] || 8) + 1;
    return w > 0 ? w - 1 : 0;
  }

  function drawNum(str, x, y) {
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      hudPiece('d' + ch, x, y);
      x += (DIGIT_W[ch] || 8) + 1;
    }
  }

  function drawHUD() {
    ctx.save();
    // 前面绘制连线等操作可能留下未恢复的变换，这里强制归零，保证 HUD 坐标是绝对像素
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;

    // 第一行：Class / 难度 / Lv / 等级 / 关卡名 / 分数
    hudPiece('wClass', HUD.clsX, HUD.clsY);
    // 难度名：直接用原版字模（options_panel 的 y=94 斜体行），不再用 canvas 斜体凑。
    // 三个词的字身宽度差很多（44 / 73 / 51），样张里按基准线对齐、墨迹顶端却差 3px，
    // 原版又是按各自的 dst 落位（见 DIFF_DST），所以不能共用 Easy 那个锚点。
    // 宽度按**原版 HUD 里实际印出来的宽度**贴（图集也是照这个宽度裁的，`tools/hud_fonts.py` 的 DIFFS）：
    // 原版把难度名贴在固定的槽里，Normal 末字 `l` 的尾巴最后 2 列、Hard 最后 1 列是被切掉的，
    // 移植版照抄这个截断，整词原尺寸贴、不做横向压缩。
    (function () {
      var m = HUDM['f' + G.diff.name];
      if (!m) return;
      var dst = DIFF_DST[G.diff.key] || DIFF_DST.easy;
      ctx.drawImage(IMG_HUD, m.x, m.y, m.w, m.h, dst[0], dst[1], m.w, m.h);
    })();
    hudPiece('wLv', HUD.lvX, HUD.lvY);
    drawNum(String(G.level), HUD.lvNumX, HUD.lvNumY);

    hudPiece('l' + (G.level % 11), HUD.nameX, HUD.nameY);

    var sc = String(G.score);
    drawNum(sc, HUD.scoreRX + 1 - numWidth(sc), HUD.scoreY);

    // 第二行：生命图标 + 生命值 + Hint + 提示值
    // 生命星不再从截图抠，直接用样张 (0,25) 的 20×30 单元格（0x47f5c0 附近 src(0,25,20,30)）
    // 生命点数用完（0，或洗牌自杀扣成 -1）后，原版这一格什么都不画 —— 星和数字一起消失
    if (G.lives > 0) {
      hudPiece('life', HUD.lifeX, HUD.lifeY);
      drawNum(String(G.lives), HUD.lifeNumX, HUD.lifeNumY);
    }
    // 提示次数用完（0）后，这一格也不画了 —— "Hint" 字样和数字一起消失（用户 2026-12-11 口径，
    // 与生命格同一处理；菜单标题照旧停在「提示:剩 0 次」）
    if (G.hints > 0) {
      hudPiece('wHint', HUD.hintX, HUD.hintY);
      drawNum(String(G.hints), HUD.hintNumX, HUD.hintNumY);
    }

    // 时间条：黄框 + 原版渐变条按剩余比例裁左侧
    ctx.fillStyle = '#000';
    ctx.fillRect(HUD.fillX, HUD.fillY, HUD.fillW, HUD.fillH);
    // 时间条按剩余比例裁：原版 0x4800df 是 `1 - 已用/(总时×1000)`
    var raw = Math.max(0, 1 - G.timeUsed / (G.timeMax * 1000));
    var frac = Math.min(1, raw);
    var bm = HUDM['bar'];
    if (bm && IMG_HUD.complete) {
      var cw = Math.max(1, Math.round(bm.w * frac));
      ctx.drawImage(IMG_HUD, bm.x, bm.y, cw, bm.h, HUD.fillX, HUD.fillY, cw, bm.h);
      // 超出上限的部分：白色条从右侧溢出
      if (raw > 1) {
        var over = Math.min(raw - 1, 0.8) * HUD.fillW;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(HUD.fillX + HUD.fillW, HUD.fillY, over, HUD.fillH);
      }
    }
    // 外框：原版是 1px 纯黄实线（实测 y=33 与 y=51、x=257 与 x=560），用 fillRect 保证落在整像素
    ctx.fillStyle = '#ffff00';
    ctx.fillRect(HUD.barX, HUD.barY, HUD.barW, 1);                      // 上
    ctx.fillRect(HUD.barX, HUD.barY + HUD.barH - 1, HUD.barW, 1);       // 下
    ctx.fillRect(HUD.barX, HUD.barY, 1, HUD.barH);                      // 左
    ctx.fillRect(HUD.barX + HUD.barW - 1, HUD.barY, 1, HUD.barH);       // 右
    ctx.restore();
  }

  // 特殊事件讯息的两套样式：
  //   忠实版 —— 原版实测（安装版 Kawai.EXE，DWM 截图逐像素量的）：
  //     颜色 (192,255,192) 浅绿，字体声明为「新細明體」（属性块里 BIG5 的 b773b2d3a9fac5e9），
  //     换算是 22px 见方的字身，水平居中于客户区（两次不同文案的墨水中心都在 x=384.5），
  //     墨水竖直范围 客户区 y=70..89（HUD 70px 条正下方、盘面上缘之上），无描边、无淡入淡出，
  //     触发后整条停留约 4.2 秒才消失。
  //   增强版 —— 早期移植版那套（黄字黑描边、底部居中、3.2s 淡出），归档保留。
  var MSG_FAITHFUL = {
    font: '22px "PMingLiU", "新細明體", "MingLiU", "SimSun", "Songti SC", serif',
    color: '#c0ffc0',
    cx: W / 2,      // 384
    baseY: 89,      // 墨水落在 y=70..89：实测（无头 Edge 截图量墨水）基线 89 时墨水正好压这条带
    hold: 4.2
  };
  var MSG_ENHANCED = { font: 'bold 15px "SimHei", "SimSun", sans-serif', color: '#ffe000', hold: 3.2, fade: 0.6 };

  // 特殊事件的讯息 Label（原版没有窗口化的 Label，文字是直接画在 HUD 下方那条黑带上的）
  function drawMsg() {
    if (!G || !G.msg) return;
    var age = (performance.now() - G.msg.t) / 1000;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (FEATURES.faithfulMsg) {
      if (age > MSG_FAITHFUL.hold) { G.msg = null; ctx.restore(); return; }
      ctx.font = MSG_FAITHFUL.font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = MSG_FAITHFUL.color;
      ctx.fillText(G.msg.text, MSG_FAITHFUL.cx, MSG_FAITHFUL.baseY);
    } else {
      if (age > MSG_ENHANCED.hold) { G.msg = null; ctx.restore(); return; }
      var alpha = age > MSG_ENHANCED.hold - MSG_ENHANCED.fade
        ? (MSG_ENHANCED.hold - age) / MSG_ENHANCED.fade : 1;
      ctx.globalAlpha = alpha;
      ctx.font = MSG_ENHANCED.font;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineJoin = 'round';
      ctx.strokeText(G.msg.text, W / 2, 458);
      ctx.fillStyle = MSG_ENHANCED.color;
      ctx.fillText(G.msg.text, W / 2, 458);
    }
    ctx.restore();
  }

  function drawTitle() {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    if (IMG_TITLE.complete && IMG_TITLE.width) ctx.drawImage(IMG_TITLE, TITLE_X, TITLE_Y);
    // 那行字带黑色透明键：只有字形本身覆盖，背后标题图的部分透上来
    if (IMG_CPS.complete && IMG_CPS.width) ctx.drawImage(IMG_CPS, CPS_X, CPS_Y);
  }

  function drawPause() {
    // 原版规则：「暫停時間，但是不顯示排面」——整屏黑底 + 暂停图，牌面完全不可见
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    if (IMG_PAUSE.complete && IMG_PAUSE.width)
      ctx.drawImage(IMG_PAUSE, PAUSE_X, PAUSE_Y);
    drawHUD();      // 原版暂停时 HUD 仍在（run/scene_pause2.png 可见 Class/Lv/时间条/分数）
  }

  // ---------- 主循环 ----------
  // 0x489f11 使用实际 tick 差。连线期间保留点击时的已用值，退时后再补进这段时间。
  function advanceClock() {
    if (pending || !G || G.state !== 'playing' || scene !== 'playing' || modal.classList.contains('on')) return;
    var now = Math.floor(performance.now());
    G.timeUsed += now - last;
    last = now;
    if (G.timeUsed >= G.timeMax * 1000) {
      G.timeUsed = G.timeMax * 1000;
      gameOver('時間能量用盡，遊戲結束。');
    }
  }
  function frame(now) {
    if (pending && now - pending.t0 >= CLEAR_HOLD) commitClear();
    advanceClock();
    render();
    requestAnimationFrame(frame);
  }

  function render() {
    ctx.clearRect(0, 0, W, H);
    if (scene === 'title') { drawTitle(); return; }
    if (!G) { drawTitle(); return; }
    // 暂停页整屏黑底 + 暂停图；忠实版里点过「提示 / 重新洗牌」之后盘面被重画出来
    if (scene === 'paused' && !(FEATURES.pauseMenuActions && pauseRevealed)) { drawPause(); return; }
    drawBg(bgName());
    // 原版 HUD 区是整块纯黑，背景图只在盘面及以下可见
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, 92);
    drawBoard();
    drawLine();      // 线压在牌块上面：原版实测线从走廊一路画到格子中心，盖在牌面之上
    drawHUD();
    drawMsg();
  }

  // ---------- 交互 ----------
  function startGame(diffKey) {
    // 已经开始一局：游戏菜单的前三项（单人 / 2人合作 / 2人网路连线）是禁用的，
    // F1~F3 热键走同一条路，这里统一挡掉，避免中途换难度把当前这局顶掉。
    if (G && (G.state === 'playing' || G.state === 'clear')) return;
    // 难度没解锁：原版对应的菜单项是灰的，F2 / F3 敲下去什么也不发生 —— 不再弹提示框
    if (!diffUnlocked(diffKey)) return;
    stopDemo();
    CLEAR_HOLD = FEATURES.clearHold;
    G = L.newGame(diffKey);
    last = Math.floor(performance.now());
    scene = 'playing';
    pauseRevealed = false;
    pending = null; G.hintPair = null; G.lastHint = null;
    // 开局没有音效：原版进关 0x47e5d0 全函数一次 PlaySound 都没有（402 是「重新洗牌」的声音）
    Music.play();          // 原版 Form_Load 就在这里起 MIDI
    syncHintMenu();        // 开局重置提示次数 → 标题改成「提示:剩 N 次」
  }

  function cellAt(px, py) {
    var g = geom();
    var c = Math.floor((px - g.x) / (TILE_W * g.s));
    var r = Math.floor((py - g.y) / (TILE_H * g.s));
    if (c < 0 || r < 0 || c >= G.cols || r >= G.rows) return -1;
    var idx = r * G.cols + c;
    return G.grid[idx] ? idx : -1;
  }

  function clickCell(idx) {
    // 点空格 / 边距：原版直接返回，什么都不做（0x49dc40 cmp word[cell],-1; jne 退出）
    if (idx < 0) return;
    // 上一对的连线还在画（CLEAR_HOLD 内）：原版有 cur2 连点保护，这里整段忽略输入
    if (pending) return;
    advanceClock();
    if (G.state !== 'playing') return;
    if (G.selected === null) { G.selected = idx; sfx('select'); return; }
    // 点回同一张：取消选中，原版这条路径不播音效（0x49dc6b 只调 ClearSel(1)+刷新）
    if (G.selected === idx) { G.selected = null; return; }
    var a = G.selected, b = idx;
    // 忠实版：点了第二张不同的牌就等于触发 Judge，原版在这里 ClearSel(3) 把提示一起清掉，
    // 不管这一对最后是消掉、类型不同还是路径不通。
    // 增强版不清：提示一直留到被提示的那一对真被消掉（见 commitClear）。
    if (!FEATURES.hintPersist) G.hintPair = G.lastHint = null;
    // 类型不同：原版清空两张并播 201（0x4989e4）；同时 ClearSel(3) 把提示高亮一起清掉
    if (L.kindOf(G.grid[a]) !== L.kindOf(G.grid[b])) { sfx('cancel'); G.selected = null; return; }
    var path = L.connect(G.grid, G.cols, G.rows, a, b);
    // 同类型但路径不通：原版同样清空两张，播 204（0x498990）；提示高亮一并清除
    if (!path) { sfx('error'); G.selected = null; return; }
    // 判定成立：先把连线画出来，两张牌先留着，CLEAR_HOLD 之后再一起消失
    //（实测原版就是这样：线先出，约 100ms 后两格 state 同一瞬间归零）
    G.selected = null;
    sfx('match');
    var self = pending = { a: a, b: b, type: G.grid[a], pts: path, t0: performance.now() };
    // 停留结束由定时器触发（rAF 在后台标签页会停，不能只靠它）
    setTimeout(function () { if (pending === self) commitClear(); }, CLEAR_HOLD);
  }

  // 特殊事件触发判定 —— 只认「先点那张」的图案号：
  //   忠实版：原版 +4 类型 = 0 基图案号 → 图案 1/7/21/32（1 基 2/8/22/33），见 core.js LUCKY_PICS
  //   增强版：早期移植版的 36 类合并编号，kindOf(1 基图案号) ∈ {1,7,21,32}
  function luckyHit(pic) {
    if (FEATURES.eventKindNumbering) return [1, 7, 21, 32].indexOf(L.kindOf(pic)) >= 0;
    return L.isLuckyPic(pic);
  }

  // 连线停留结束：这一帧里连线与两张牌同时消失，计分/加时/重排也都在这一刻结算，
  // 与原版「清格 → 按规则重排 → 计分」是同一次刷新。
  function commitClear() {
    var p = pending; pending = null;
    if (!p) return;
    // 特殊事件：原版在写空格子之前判断——**先点那张**的类型（记录 +4，不是图案号 +2）属于 1/7/21/32
    // 且本关**已用时间 ≤ 25 000 ms** 才抽奖（0x4985b8/0x498631/0x4986aa/0x49871d + 0x498527 时间闸门）
    if (G.timeUsed <= 25000 && luckyHit(p.type)) specialEvent();
    // 提示高亮：被提示的两张里只要有任意一张在这一步消失（不管是它俩自己配对，
    // 还是其中一张被别的同型牌带走），这组提示就作废；否则（增强版）留着，跟着重排挪位置
    if (G.lastHint && (G.lastHint.indexOf(p.a) >= 0 || G.lastHint.indexOf(p.b) >= 0)) {
      G.hintPair = null;
      G.lastHint = null;
    }
    G.grid[p.a] = 0; G.grid[p.b] = 0;
    // 每对得分 = (关卡序号+1) × 10
    G.score += L.pairScore(G.level);
    // 每对退时间（原版 0x498900：剩余 >10 秒退 2 秒，≤10 秒退 4 秒，可退成负已用→白条溢出）
    G.timeUsed -= L.timeGain(G.timeMax, G.timeUsed);
    // 消除后按本关规则重排剩余牌（原版 0x4991c0 分派）
    var rf = L.reflow(G.level, G.grid, G.cols, G.rows);
    G.grid = rf.grid;
    // 重排结果直接生效：原版没有位移过渡，牌下一帧就落在新格子上
    if (G.lastHint) remapHint(rf.moves);
    advanceClock();
    if (G.state === 'playing') afterRemove();
    updateMenus();
    if (p.showScores && G.state === 'playing') showScores();
  }

  function afterRemove() {
    if (L.countLeft(G.grid) === 0) { levelClear(); return; }
    if (!L.firstPair(G.grid, G.cols, G.rows)) noMoves();
  }

  function noMoves() {
    // 出现无解局面：原版走的就是「重新洗牌」那一支 —— 主循环 0x489fa7 把状态置 2，
    // 0x489fb0 起按 state 1/2/3 分派到 [esi+0x740/0x744/0x748]；而「已無牌可消除，遊戲結束。」
    // 整份程序只有洗牌函数 0x485b61 一处引用。所以自动换牌同样是：402 → 生命 -1 →
    // 扣成负数就 401 + 殘局（只有那一句，见 0x485b7c）→ 成绩登记；生命还 ≥0 就静默洗到有解。
    // 原版没有「已无牌可消，自动扣 1 点生命并重新换牌」这种提示框，也没有 204 音，这里一并对齐。
    if (FEATURES.shuffleLockedAtZero && G.lives <= 0) {
      gameOver('已無牌可消除，遊戲結束。', true);   // 增强版：洗牌项灰了，但死局照样结束
      return;
    }
    useShuffle();
  }

  function levelClear() {
    // 过关分完全按原版 0x4a0cc0 算：剩余秒取「总时 − trunc(已用ms/1000)」（不足 1 秒向上取整），
    // 关数项用 (关数+1) 档、生命/提示按**过关瞬间 +1 之后**的值 —— 这三份 +1 都由 L.clearBonus 内部折算，
    // 实际发放仍在 nextLevel（用户 2026-12-11 口径：点「確定」才算到身上）。
    var total = L.clearBonus(G.level, L.scoreSec(G.timeMax, G.timeUsed), G.lives, G.hints);
    G.score += total;
    G.cleared = G.level + 1;
    G.state = 'clear';
    sfx('clear');

    var body = '過關成功，請進入第 ' + (G.level + 1) + ' 關。\n'
             + '剩餘時間、生命值和關數依照比例，可以獲得 ' + total + ' 分。';
    dialog('成功', body, [{ label: '確定', cb: nextLevel }]);
  }

  function nextLevel() {
    // 过关奖励：点过「確定」进下一关时才结算 +1 生命、+1 提示（0x484280 的内容，时机后移）。
    // 过关分里的这三份 +1 已在 levelClear 的 clearBonus 里折算了，这里只负责真正发给玩家。
    G.lives += 1;
    G.hints += 1;
    syncHintMenu();        // 提示次数变了 → 菜单标题「提示:剩 N 次」
    if (G.level >= 10) { finishAll(); return; }
    G.level += 1;
    G.timeUsed = 0;
    G.tint = L.pickTint(G.tint);
    G.grid = L.newBoard(G.cols, G.rows);
    last = Math.floor(performance.now());
    G.msg = null;
    G.selected = null; G.hintPair = null; G.lastHint = null;
    pending = null;
    G.state = 'playing';
    scene = 'playing';
    // 特殊事件不再每关抽一次：改由 clickCell 在消掉类型 1/7/21/32 的牌时触发（见 3.8.8）
    // 进关同样没有音效（见 startGame 注释）
    updateMenus();
  }

  // 特殊事件：原版用 Int(Rnd()*100) 按区间分派（合计 100%），
  // 结果显示在 HUD 的讯息 Label 上（V3.0 改进第 6 条），不是弹窗。
  // 音效 id 是分支里现赋的（0x4a130e 先把 [ebp-0x20] 置成默认 207，各分支再覆写）：
  //   210 超級大獎 / 頭獎（0x4a1452、0x4a14c0）
  //   209 二獎 / 三獎 / 提示+2（0x4a151a、0x4a1582、0x4a167d）
  //   208 倒扣提示 / 倒扣生命（0x4a1800、0x4a185e）
  //   其余四档**不覆写**、保持 207：普獎 1000 分、提示+1、安慰獎、倒扣時間
  //   → 所以「安慰獎 +7 秒」和「倒扣 −7 秒」在原版里本来就是同一个音效（207.wav），
  //     208.wav 是倒扣提示/生命专用的「打雷」，之前我们把它当成通用负向音效，播错了。
  //   增强版有一处有意偏离：倒扣時間改用 208（见 FEATURES.penaltyTimeSfx208）。
  var EV_SFX = ['ev_big', 'ev_big', 'ev_ok', 'ev_ok', 'ev_mid', 'ev_ok',
                'ev_mid', 'ev_mid', FEATURES.penaltyTimeSfx208 ? 'ev_bad' : 'ev_mid', 'ev_bad', 'ev_bad'];
  function specialEvent() {
    if (EDITION === 'faithful') L.random.randomize(false);
    var r = L.random.index(100), pick = L.EVENTS[0], n = 0;
    for (var i = 0; i < L.EVENTS.length; i++) {
      r -= L.EVENTS[i].p;
      if (r < 0) { pick = L.EVENTS[i]; n = i; break; }
    }
    var e = pick.effect, text = pick.text;
    if (e.lives) {
      if (e.lives < 0 && G.lives <= 0) {
        text = '因為生命點數已經用盡，所以不倒扣生命點數，不知道該高興還是難過...';
        e = {};
      }
      G.lives = Math.max(0, G.lives + (e.lives || 0));
    }
    if (e.hints) {
      G.hints += e.hints;   // 原版 0x4a17f0 允许倒扣到负数
      if (EDITION === 'enhanced') G.hints = Math.max(0, G.hints);
      syncHintMenu();
    }
    if (e.score) G.score += e.score;
    // 原版这两档直接作用在已用时间上（安慰獎 0x4a1734 fsub 7000、倒扣 0x4a1795 fadd 7000），
    // 不夹最小剩余：倒扣把已用推过总时，下一帧就「時間能量用盡」
    if (e.time) G.timeUsed -= e.time * 1000;
    G.msg = { text: text, t: performance.now() };
    sfx(EV_SFX[n] || 'ev_mid');
  }

  function finishAll() {
    stopDemo();
    G.state = 'over';
    sfx('win');
    // 原版破关支（0x4847d8）只把第 11 关的过关分加进 0x4a3134，**不加「剩余生命×50」**
    // （生命×50 只在时间耗尽那支 0x485e19），所以这里不再补生命分。
    save.cleared[G.diff.key] = true;
    persist();
    var txt;
    if (G.diff.key === 'easy') txt = '恭喜破關!!您以後可以挑戰[Normal難度]，祝您玩的愉快。';
    else if (G.diff.key === 'normal') txt = '恭喜破關!!您以後可以挑戰[Hard難度]，祝您玩的愉快。';
    else txt = '恭喜破關!!您已經是連連看的專家，現在可以試著成為線上排行榜的第一名!!';
    var body = '真是厲害!!恭喜完成此難度的所有關卡!!\n\n累計總得分為 ' + G.score + ' 分\n\n' + txt
             + '\n\nPS:sorry,目前沒有漂亮的破關畫面，歡迎投稿喔。\nPS:。。。。。最後，再次恭喜破關。。。。。^____^';
    dialog('恭喜破關', body, [{ label: '確定', cb: askName }]);
    updateMenus();
  }

  // plain = 只有那一句话的殘局框：洗牌自杀（生命扣成 -1）走这条 ——
  // 原版 0x485b7c 的 MsgBox 只塞了「已無牌可消除，遊戲結束。」一条字符串，
  // 没有「剩餘生命能量…」也没有「累計總得分…」，而且 0x485b96 起直接进成绩登记，不加生命分。
  function gameOver(reason, plain, silent) {
    if (!G || G.state === 'over') return;
    stopDemo();
    G.state = 'over';
    pending = null;
    if (!silent) sfx('over');
    var body = reason;
    if (!plain) {
      // 原版计时器结束结算（0x485e19 imul bx,0x32）：剩余生命点数 × 50 分
      var lifeScore = G.lives * 50;
      G.score += lifeScore;
      body += '\n剩餘生命能量可以獲得 ' + lifeScore + ' 分\n累計總得分為 ' + G.score + ' 分';
    }
    dialog('殘局', body, [{ label: '確定', cb: askName }]);
    updateMenus();
  }

  // 原版三条结算路径均先比较 Easy 第十名，确定后再比较当前难度第十名。
  function scoresFor(diff) {
    return save.scores.filter(function (row) { return !diff || row.diff === diff; }).slice(0, 10);
  }
  function beatsTenth(score, diff) {
    var rows = scoresFor(diff);
    return score > (rows.length === 10 ? rows[9].score : 0);
  }
  function recordScore(row) {
    if (EDITION === 'faithful' && !beatsTenth(row.score, row.diff)) return false;
    var i = save.scores.findIndex(function (old) { return old.score < row.score; });
    save.scores.splice(i < 0 ? save.scores.length : i, 0, row);
    // 沿用旧键。兼容增强版总榜前 50 和三个难度各自的前十，平分保留先后次序。
    var seen = {};
    save.scores = save.scores.filter(function (s, index) {
      seen[s.diff] = (seen[s.diff] || 0) + 1;
      return index < 50 || seen[s.diff] <= 10;
    });
    persist();
    return true;
  }
  function askName() {
    scene = 'title';
    updateMenus();
    if (EDITION === 'faithful' && !beatsTenth(G.score, 'Easy')) return;
    var lv = G.cleared;
    var html = '<fieldset class="round-summary"><legend>本局成绩</legend>'
      + '<div>难度　<b>' + G.diff.name + '</b></div><div>过关　<b>' + lv + '</b></div>'
      + '<div>得分　<b>' + G.score + '</b></div></fieldset>'
      + '<div class="dlg-row"><label for="pname">玩家名称(<span class="ak">N</span>)</label>'
      + '<input type="text" id="pname" maxlength="50" autocomplete="off" aria-describedby="nameNote"></div>'
      + '<div id="nameNote" role="status">' + storageNote() + '</div>'
      + '<div class="dlg-btns"><button id="ok"><span class="lbl">確定</span></button><button id="skip"><span class="lbl">取消</span></button></div>';
    open(shell('登记成绩', html, 'dlg-register'), null, 0);
    var nameEl = document.getElementById('pname');
    nameEl.oninput = function () {
      nameEl.removeAttribute('aria-invalid');
      document.getElementById('nameNote').textContent = storageNote();
    };
    document.getElementById('ok').onclick = function () {
      if (!nameEl.value && EDITION === 'faithful') {
        document.getElementById('nameNote').textContent = '必須輸入玩家名稱.';
        nameEl.setAttribute('aria-invalid', 'true');
        sfx('ding'); nameEl.focus();
        return;
      }
      var row = { name: (nameEl.value || 'Player').slice(0, 50), score: G.score, diff: G.diff.name,
                  level: lv, date: Date.now() };
      var inserted = recordScore(row);
      closeModal();
      showScores({ row: row, inserted: inserted });
    };
    document.getElementById('skip').onclick = closeModal;
  }

  function storageNote() {
    if (demo) return '演示模式，成绩仅在当前页面有效。';
    if (unreadable) return '无法完整读取存档，已保留原档。本次更改仅在当前页面有效。';
    return memoryOnly ? '写入失败，本次更改仅在当前页面有效。' : '成绩保存在本机浏览器中。';
  }

  function showScores(result, initial) {
    stopDemo();
    advanceClock();
    if (pending) { pending.showScores = true; return; }
    if (modal.classList.contains('on')) return;
    var original = EDITION === 'faithful', fromResult = !!(result && result.row);
    var tabs = original ? ['Easy', 'Normal', 'Hard'] : ['总榜', 'Easy', 'Normal', 'Hard'];
    var current = initial || (original && G ? G.diff.name : tabs[0]);
    var html = '<div class="rank-tabs" role="tablist" aria-label="难度">' + tabs.map(function (name) {
      return '<button role="tab" aria-controls="ranks">' + name + '</button>';
    }).join('') + '</div><div class="rank-page" id="ranks" role="tabpanel">'
      + '<div class="rank-view"><table class="score" aria-label="前十名"><thead><tr>'
      + '<th>名次</th><th>得分</th><th>玩家名称</th><th>过关</th><th>难度</th></tr></thead>'
      + '<tbody></tbody></table></div></div>'
      + '<div class="rank-status" role="status"><span></span><span></span></div>'
      + '<div class="dlg-btns"><button id="clr"><span class="lbl">清除记录(<span class="ak">D</span>)...</span></button>'
      + '<button id="close"><span class="lbl">关闭</span></button></div>';
    open(shell('本机榜单', html, 'dlg-wide'), null, 1);
    var buttons = dlg.querySelectorAll('[role=tab]'), status = dlg.querySelectorAll('.rank-status span');
    function display(name) {
      current = name;
      buttons.forEach(function (button) {
        var on = button.textContent === name;
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
      });
      var rows = scoresFor(name === '总榜' ? null : name);
      var body = dlg.querySelector('tbody');
      body.textContent = '';
      for (var i = 0; i < 10; i++) {
        var s = rows[i], tr = body.insertRow();
        var cells = [i + 1, '', '', '', ''];
        if (s && (s.score || !original)) {
          cells = [i + 1, s.score, s.name, Number.isInteger(s.level) ? s.level : '—', s.diff];
          if (fromResult && s === result.row) tr.className = 'rank-new';
        }
        cells.forEach(function (value) { tr.insertCell().textContent = value; });
        if (s) tr.cells[2].title = s.name;
      }
      status[0].textContent = rows.length ? rows.length + ' 条记录' : '暂无记录';
      status[1].textContent = fromResult && !result.inserted && !memoryOnly ? '本次得分未进入该难度前十名。' : storageNote();
    }
    buttons.forEach(function (button, i) {
      button.onclick = function () { display(tabs[i]); };
      button.onkeydown = function (e) {
        var delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!delta && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        var j = delta ? (i + delta + tabs.length) % tabs.length : e.key === 'Home' ? 0 : tabs.length - 1;
        display(tabs[j]); buttons[j].focus();
      };
    });
    display(current);
    document.getElementById('close').onclick = closeModal;
    var clear = document.getElementById('clr');
    clear.disabled = (original && fromResult) || !save.scores.length || unreadable;
    clear.onclick = function () {
      function back() { showScores(null, current); }
      dialog('警告！清除成績記錄', '警告！此功能將清除所有難度的成績記錄，確定要清除嗎？', [
        { label: '確定', cb: function () { save.scores = []; persist(); back(); } },
        { label: '取消', cb: back }
      ], 1);   // 0x49409a，0x131 = MB_OKCANCEL | MB_ICONEXCLAMATION | MB_DEFBUTTON2
    };
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  // ---------- 对话框 ----------
  // 外壳用 98.css：.window（银灰 + 四层浮雕边）+ .title-bar（蓝渐变 + ✕）。
  // 版式照原版 VB6 MsgBox：左边 32×32 感叹号（原版 23 处 rtcMsgBox 里游戏用的是
  // vbExclamation = 0x30），右边文案，按钮右对齐。标题取原版字符串表里的原文
  // （成功 / 殘局 / 恭喜破關 / 提示 / 警告！清除成績記錄）。
  var modal = document.getElementById('modal'), dlg = document.getElementById('dlg');

  function shell(title, bodyHtml, cls) {
    return '<div class="window dlg' + (cls ? ' ' + cls : '') + '" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">'
      + '<div class="title-bar">'
      + '<div class="title-bar-text" id="dlgTitle">' + esc(title) + '</div>'
      + '<div class="title-bar-controls"><button aria-label="Close" tabindex="-1" title="关闭"></button></div>'
      + '</div>'
      + '<div class="window-body">' + bodyHtml + '</div></div>';
  }

  // 标题栏 ✕ 与 Esc 走最后一个按钮：原版 MB_OK 的 ✕ 就是「確定」，
  // 確定/取消 的框里则是「取消」（清除成績記錄那处本来就是 MB_DEFBUTTON2）。
  var modalDefault = null, modalCancel = null, returnFocus = null;
  function activateLast() {
    if (modalCancel) modalCancel.click(); else closeModal();
  }
  function focusDialog() {
    (dlg.querySelector('#pname') || modalDefault || dlg.querySelector('.title-bar-controls button')).focus({ preventScroll: true });
  }
  function open(html, btns, defaultIndex) {
    if (!modal.classList.contains('on')) returnFocus = document.activeElement;
    if (!btns || !btns[0] || btns[0].cb !== nextLevel) stopDemo();
    closeMenus();
    dlg.innerHTML = html;
    // 每个框都从居中原位开（拖过的位置不沿用），再挂上标题栏拖动与右键系统菜单
    dlgOff.x = 0; dlgOff.y = 0; applyOff(dlg, dlgOff);
    modal.classList.add('on');
    if (blockerEl) blockerEl.classList.add('on');   // 主窗整扇禁用（见 outsideModal）
    var bar = dlg.querySelector('.title-bar');
    if (bar) {
      bindDrag(bar, dlg, dlgOff, viewBounds, function () { return SCALE; });   // 模态框能拖出主窗（只受视口限制）
      bar.addEventListener('contextmenu', function (e) {
        e.preventDefault(); e.stopPropagation();
        openSysMenu('dlg', e.clientX, e.clientY, 'context');
      });
    }
    var els = dlg.querySelectorAll('.dlg-btns button');
    Array.prototype.forEach.call(els, function (el, i) {
      el.onclick = function () {
        closeModal();
        if (btns && btns[i] && btns[i].cb) btns[i].cb();
      };
    });
    var x = dlg.querySelector('.title-bar-controls button');
    if (x) x.onclick = activateLast;
    modalDefault = els[defaultIndex || 0] || null;
    modalCancel = els[els.length - 1] || null;
    if (modalDefault) modalDefault.classList.add('default-btn');
    dlg.onfocusin = function (e) {
      var focused = e.target.closest('.dlg-btns button') || modalDefault;
      els.forEach(function (b) { b.classList.toggle('default-btn', b === focused); });
    };
    helpEl.inert = true;
    clampInto(dlg, dlgOff, viewBounds(), SCALE);
    focusDialog();
    syncFocus();          // 模态框拿到焦点，主窗标题栏转非激活
  }
  function closeModal() {
    last = Math.floor(performance.now());
    modalDefault = modalCancel = null;
    helpEl.inert = false;
    modal.classList.remove('on');
    if (blockerEl) blockerEl.classList.remove('on');
    closeMenus();
    front = 'app';        // 模态框是主窗拉起来的，关掉焦点回主窗
    syncFocus();          // 焦点回到主窗
    if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function dialog(title, body, btns, defaultIndex) {
    var html = '<div class="dlg-main">'
      + (A.dlgWarn ? '<img class="dlg-ico" src="' + A.dlgWarn + '" alt="">' : '')
      + '<div class="dlg-text">' + esc(body) + '</div></div>'
      + '<div class="dlg-btns">' + btns.map(function (b, i) {
        // 文字包一层 .lbl：按下时整块右下移 1px（Win98 按钮的按下态，见 index.html 的 button > .lbl）
        return '<button data-i="' + i + '"><span class="lbl">' + esc(b.label) + '</span></button>';
      }).join('') + '</div>';
    // dlg-msg：消息框宽度由文案撑开（去掉 280px 下限，单行框不再右侧一大片空）
    open(shell(title, html, 'dlg-msg'), btns, defaultIndex);
  }

  // 关闭网页：浏览器只允许脚本关闭「由脚本打开的」窗口，其余情况 window.close() 会被静默拦掉，
  // 因此失败时退化为提示用户手动关。标题栏 ✕ 与「结束离开」都走这里。
  function closeWindow() {
    Music.stop();          // 原版结束流程 0x487840 会 close MyMidi
    try { window.open('', '_self'); } catch (e) {}
    window.close();
    setTimeout(function () {
      if (document.hidden) return;
      dialog('关闭', '浏览器不允许网页自行关闭窗口，请按 Ctrl+W 关闭本页。', [{ label: '確定' }]);
    }, 150);
  }

  // ---------- 窗口移动 / 系统菜单 ----------
  // 整个页面就是一块「屏幕」：主窗和模态框都长在 #app 里。位移一律记成 relative 的
  // left/top 偏移，不碰 transform —— fit() 的整数倍缩放正挂在 #app 上，混在一起坐标就算花了。
  // 主窗偏移是屏幕像素（#app 自己不被缩），模态框在 #app 的 scale 里，位移要除以 SCALE。
  var appEl = document.getElementById('app');
  var stageEl = document.getElementById('stage');
  var sysMenu = document.getElementById('sysmenu');
  var helpEl = document.getElementById('helpWin');   // 「游戏文字说明」窗口（原版 hh.exe 那扇）
  var SCALE = 1;                       // fit() 写入：桌面 1x/2x/3x；手机上物理像素档 1/dpr（如 1/3）
  var appOff = { x: 0, y: 0 };
  var dlgOff = { x: 0, y: 0 };

  // ---------- 窗口激活状态（Win32 的 SetForegroundWindow 口径）----------
  // 桌面上同时只有一个活动窗口：没开模态框时是主窗，开了就是模态框。页面本身失焦
  //（点到桌面、切到别的标签/窗口）时一个活动窗口都没有 —— 两扇窗的标题栏都画成非激活：
  // 98.css 的 .title-bar.inactive（灰渐变）+ 文字 #C0C0C0（Win98 的 InactiveTitleText）。
  var blockerEl = document.getElementById('blocker');
  // 本页有没有拿到焦点：window focus/blur 写；初次按 document.hasFocus() 取一次
  //（在后台标签里打开时标题栏一开始就该是灰的）
  var pageActive = (typeof document.hasFocus === 'function') ? document.hasFocus() : true;
  // 本程序是不是「前台窗口」：点窗体外的青绿桌面 = 点到桌面（Win9x 里激活 Program Manager），
  // 本程序连同它的模态框一起转非激活；点回窗体任意处重新激活。页面内的桌面只是背景，
  // 浏览器不会替我们做这件事，得自己记账。
  var deskActive = true;

  // 本程序里最上头的那扇「程序窗口」：主窗 'app' 或说明档窗 'help'（模态框永远压在上面）
  var front = 'app';

  function activeWindow() {
    if (!pageActive || !deskActive) return null;
    if (modal.classList.contains('on')) return 'dlg';
    return front;
  }

  function syncFocus() {
    var act = activeWindow();
    [[appEl, 'app'], [dlg, 'dlg'], [helpEl, 'help']].forEach(function (w) {
      var bar = w[0].querySelector('.title-bar');
      if (bar) bar.classList.toggle('inactive', w[1] !== act);
    });
    // 叠放顺序同 Win32：前台那扇压在另一扇上面（说明档窗与主窗都会挡到对方时才有差别）
    // z-index 写在两扇窗自己身上（#app / #helpWin），不写整屏的 #wrap —— 见 index.html 里那条注释
    if (act) {
      var helpTop = act === 'help';
      helpEl.style.zIndex = helpTop ? '60' : '40';
      appEl.style.zIndex = helpTop ? '40' : '60';
    }
  }

  // 模态框标题栏闪 6 下、整串 1.1 秒（2026-12-11 用户定；此前是两下 / 400ms）。
  // Win32 的 FlashWindow 就是反复翻转「激活 / 非激活」，一下 = 两个相位（非激活 → 激活），
  // 所以 6 下 = 12 个相位，每相位 1100 / 12 ≈ 91.7ms，末尾再按真实状态收尾。
  var FLASH_COUNT = 6;                     // 闪几下
  var FLASH_TOTAL = 1100;                  // 整串多长（ms）
  var FLASH_PHASE = FLASH_TOTAL / (FLASH_COUNT * 2);
  var flashTimers = [];
  function flashBar(bar) {
    if (!bar) return;
    flashTimers.forEach(clearTimeout);
    flashTimers = [];
    for (var i = 0; i < FLASH_COUNT * 2; i++) {
      (function (off, at) {
        flashTimers.push(setTimeout(function () { bar.classList.toggle('inactive', !!off); }, at));
      })(i % 2 === 0 ? 1 : 0, i * FLASH_PHASE);
    }
    flashTimers.push(setTimeout(syncFocus, FLASH_TOTAL + 20));
  }

  // 模态框开着时点到它以外 = 点到 Win9x 里那个「被禁用的父窗口」：什么都不发生，
  // 只「叮」一声、模态框标题栏闪两下，键盘焦点仍留在框里（不在框里才拉回去，
  // 免得玩家正在输入姓名时被抢走光标）。
  // #blocker 盖住整扇窗（标题栏 / 菜单栏 / 棋盘），连悬停高亮和拖动一起掐掉；
  // #modal 自身的透明区（棋盘上、对话框四周）也走同一条路。
  function outsideModal(e) {
    e.preventDefault();
    e.stopPropagation();
    flashBar(dlg.querySelector('.title-bar'));
    sfx('ding');
    if (!dlg.contains(document.activeElement)) focusDialog();
  }
  blockerEl.addEventListener('pointerdown', outsideModal);
  modal.addEventListener('pointerdown', function (e) { if (e.target === modal) outsideModal(e); });

  // 点到窗体以外的青绿「桌面」→ 本程序转非激活（Win9x：桌面被激活，程序标题栏全灰）；
  // 点回窗体任意处 → 重新激活。捕获阶段先跑，所以模态框遮罩上的那一击是
  // 「先激活、再交给 outsideModal 闪两下」，与 Win9x 的顺序一致。
  // 说明档窗口算「本程序」的一部分（它就长在这张桌面里）；点哪扇窗哪扇就升到前面。
  document.addEventListener('pointerdown', function (e) {
    var t = (e.target && e.target.closest) ? e.target : null;
    var inApp = !!(t && t.closest('#app'));
    var inHelp = !!(t && t.closest('#helpWin'));
    var inside = inApp || inHelp;
    if (inside !== deskActive) { deskActive = inside; syncFocus(); }
    // 模态框开着时焦点归它（主窗被禁用），点说明档窗不换前台窗口
    if (inside && !modal.classList.contains('on')) {
      var want = inHelp ? 'help' : 'app';
      if (want !== front) { front = want; syncFocus(); }
    }
  }, true);

  window.addEventListener('focus', function () { pageActive = true; syncFocus(); });
  window.addEventListener('blur', function () {
    // 焦点落到说明档正文的 iframe 里时，浏览器也会给宿主 window 发一次 blur —— 那不是「切到别的程序」，
    // 页面仍算前台（否则点一下正文，两扇窗的标题栏一起变灰）
    if (helpFrame && !helpEl.hidden && document.activeElement === helpFrame) return;
    pageActive = false; altPending = false; syncFocus();
  });
  syncFocus();

  // ---------- 按钮按下态（.press）----------
  // Win98 的按钮：按住下沉 → **指针拖出按钮就弹回凸起** → 拖回来又按下去 → 在外面松手什么都不做
  // （按钮不激活，只当没点）。Chrome 的 :active 在指针离开后不会撤销，光靠它做不出来，所以按下态
  // 自己管一个 .press 类；CSS 里 :active 一律让位给它（见 index.html 的 `#app button:active` 几条）。
  // 键盘也照 Win98：空格按住时按钮是凹的（click 仍由浏览器在 keyup 时发，这里不 preventDefault）。
  function pressState() {
    var cur = null, mode = '';               // mode: 'mouse' / 'key'
    function off() { if (cur) cur.classList.remove('press'); cur = null; mode = ''; }
    function press(el) { if (el) el.classList.add('press'); }
    document.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      off();
      var t = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t || t.disabled) return;
      cur = t; mode = 'mouse'; press(cur);
    }, true);
    document.addEventListener('pointermove', function (e) {
      if (!cur || mode !== 'mouse') return;
      // 拖着走的时候只有「鼠标最初按下的那个」按钮参与：划到别的按钮上也不会按下它（Win98 同）
      if (cur.contains(e.target)) press(cur); else cur.classList.remove('press');
    }, true);
    document.addEventListener('pointerup', function () { if (mode === 'mouse') off(); }, true);
    document.addEventListener('pointercancel', off, true);
    window.addEventListener('blur', off);
    document.addEventListener('keydown', function (e) {
      if (e.repeat || (e.key !== ' ' && e.key !== 'Spacebar')) return;
      var a = document.activeElement;
      if (!a || a.tagName !== 'BUTTON' || a.disabled) return;
      off(); cur = a; mode = 'key'; press(cur);
    }, true);
    document.addEventListener('keyup', function (e) {
      if (mode === 'key' && (e.key === ' ' || e.key === 'Spacebar')) off();
    }, true);
  }
  pressState();


  function applyOff(el, off) { el.style.left = off.x + 'px'; el.style.top = off.y + 'px'; }
  function viewBounds() { return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }; }
  // 拖出边界就按超出的那一侧补回来。原版窗口能被拖出屏幕，网页里那样就找不回来了，
  // 所以这里收紧：整块必须留在可视区（模态框留在棋盘区内）。
  // 窗口比可视区还大时（小屏 k=1）不强行塞进去，只保证左/上沿不越界 —— 标题栏永远露着。
  function clampInto(el, off, b, k) {
    var r = el.getBoundingClientRect(), dx = 0, dy = 0;
    if (r.width <= b.right - b.left) {
      if (r.left < b.left) dx = b.left - r.left;
      else if (r.right > b.right) dx = b.right - r.right;
    } else if (r.left < b.left) dx = b.left - r.left;
    if (r.height <= b.bottom - b.top) {
      if (r.top < b.top) dy = b.top - r.top;
      else if (r.bottom > b.bottom) dy = b.bottom - r.bottom;
    } else if (r.top < b.top) dy = b.top - r.top;
    if (dx || dy) { off.x += dx / k; off.y += dy / k; applyOff(el, off); }
  }

  // 拖窗：按住标题栏（按钮除外）跟手走，松开落位
  function bindDrag(handle, el, off, boundsFn, kFn) {
    var d = null;
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || e.target.closest('button, input, .ico')) return;   // 图标留着开系统菜单
      d = { sx: e.clientX, sy: e.clientY, ox: off.x, oy: off.y };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
      closeMenus();          // 一按标题栏就把菜单收掉（Win98 里也是这样）
    });
    handle.addEventListener('pointermove', function (e) {
      if (!d) return;
      var k = kFn();
      off.x = d.ox + (e.clientX - d.sx) / k;
      off.y = d.oy + (e.clientY - d.sy) / k;
      applyOff(el, off);
      clampInto(el, off, boundsFn(), k);
    });
    handle.addEventListener('pointerup', function () { d = null; });
    handle.addEventListener('pointercancel', function () { d = null; });
  }

  // 系统菜单里的「移动」：照 Win98，窗口粘在鼠标上走，点一下落位、Esc 取消回原位
  function startMoveMode(el, off, boundsFn, kFn, px, py) {
    var d = { sx: px, sy: py, ox: off.x, oy: off.y };
    var keyboard = !px && !py;
    var prev = document.body.style.cursor;
    document.body.style.cursor = 'move';
    function onMove(e) {
      if (keyboard) {
        d.sx = e.clientX - (off.x - d.ox) * kFn();
        d.sy = e.clientY - (off.y - d.oy) * kFn();
        keyboard = false;
      }
      var k = kFn();
      off.x = d.ox + (e.clientX - d.sx) / k;
      off.y = d.oy + (e.clientY - d.sy) / k;
      applyOff(el, off);
      clampInto(el, off, boundsFn(), k);
    }
    function stop() {
      document.body.style.cursor = prev;
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    }
    function onDown(e) {
      // 落位的那一下不往下传：否则点棋盘时会顺手选中一张牌（Win98 里这击被移动循环吃掉了）
      e.preventDefault(); e.stopPropagation();
      if (e.button === 2) { off.x = d.ox; off.y = d.oy; applyOff(el, off); }   // 右键 = 取消
      stop();
    }
    function onKey(e) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') {
        off.x = d.ox; off.y = d.oy; applyOff(el, off); stop();
      } else if (e.key === 'Enter') {
        stop();
      } else if (/^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
        keyboard = true;
        var step = (e.ctrlKey ? 1 : 8) / kFn();
        if (e.key === 'ArrowLeft') off.x -= step;
        if (e.key === 'ArrowRight') off.x += step;
        if (e.key === 'ArrowUp') off.y -= step;
        if (e.key === 'ArrowDown') off.y += step;
        applyOff(el, off);
        clampInto(el, off, boundsFn(), kFn());
      }
    }
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  }

  // 系统菜单：主窗三行（移动 / 分隔线 / 关闭），模态框两行（移动 / 关闭，没有分隔线）
  // 位置：右键跟鼠标点、Alt+空格挂标题栏左端、点图标挂标题栏下沿（anim='down' 只往下滑）
  // 右键可重新定位上次的右键菜单。菜单栏及图标入口在跟踪时则保留原选择。
  function openSysMenu(owner, px, py, source) {
    if (source === 'context') {
      if (sysMenu.classList.contains('on')) {
        if (sysMenu.dataset.source !== 'context') return;
      } else if (kb.bar || document.querySelector('#menubar > div.open')) return;
    }
    sysMenu.dataset.source = source;
    closeMenus();
    var isApp = owner === 'app';
    var items = [{ label: '移动(&M)', act: function (e) {
      if (isApp) startMoveMode(appEl, appOff, viewBounds, function () { return 1; }, e.clientX, e.clientY);
      else startMoveMode(dlg, dlgOff, viewBounds, function () { return SCALE; }, e.clientX, e.clientY);
    } }];
    if (isApp) items.push({ sep: true });
    // 本作主窗和对话框均无最大化项，两个入口都以关闭为默认项。
    items.push({ label: '关闭(&C)', accel: 'Alt+F4', bold: true, glyph: 'close',
                 act: isApp ? closeWindow : activateLast });
    sysMenu.innerHTML = '';
    renderItems(sysMenu, items);
    // 屏幕坐标 → #app 本地坐标（里面被 scale 缩过，要除回去）
    var ar = appEl.getBoundingClientRect();
    var x = (px - ar.left) / SCALE, y = (py - ar.top) / SCALE;
    sysMenu.classList.remove('on');
    sysMenu.classList.add('on');
    var w = sysMenu.offsetWidth, h = sysMenu.offsetHeight;
    var aw = appEl.offsetWidth, ah = appEl.offsetHeight;
    if (x + w > aw - 2) x = aw - 2 - w;
    if (y + h > ah - 2) y = ah - 2 - h;
    sysMenu.style.left = Math.max(2, x) + 'px';
    sysMenu.style.top = Math.max(2, y) + 'px';
    slideShow(sysMenu, source === 'icon' ? 'down' : 'diag');   // 先定位再滑出，窗口才是钉住的
  }

  // 点标题栏左上图标 = 键盘走到系统菜单那一格按 Enter：同一位置（标题栏左下角）、
  // 同一弹出方向（'down'，只往下滑）。鼠标与键盘共用这一个入口，免得两边漂。
  function openSysMenuAtIcon(owner) {
    var win = owner === 'dlg' ? dlg : appEl;
    var bar = win.querySelector('.title-bar'); if (!bar) return;
    var br = bar.getBoundingClientRect();
    openSysMenu(owner, br.left, br.bottom, 'icon');
  }

  // Alt+空格：给「最上面那个窗口」开系统菜单 —— 模态框开着就给它，否则给主窗。
  // 位置照 Win98 取标题栏左端下方，不跟鼠标。
  function openSysMenuTop() {
    var isDlg = modal.classList.contains('on');
    var bar = (isDlg ? dlg : appEl).querySelector('.title-bar');
    if (!bar) return;
    var r = bar.getBoundingClientRect();
    openSysMenu(isDlg ? 'dlg' : 'app', r.left, r.bottom, 'keyboard');
  }

  // ---------- 菜单 ----------
  // 按下菜单栏那一排按钮时为非 null（{dd} / {closed:true}），抬起即清；
  // 用来实现 Win98 的「按下展开 → 拖到菜单项上松手 = 点它」
  var menuPress = null;
  // 「设定(S) → 提示」这一项的标题：原版提示次数一变动就重写标题为「提示:剩 N 次」
  // （提示事件 0x486b9e 减 1、过关判定 0x484280 加 1、抽奖 0x4a1ef4 加减）。
  // 次数归零后停在「提示:剩 0 次」；游戏结束 / 放弃都不往回改 —— 只有程序刚启动、
  // 还没进过任何一局时，才是设计期那两个字的「提示」。
  var hintMenuN = null;                        // null = 还没进过局（显示「提示」）
  function hintMenuText() {
    return hintMenuN === null ? '提示' : '提示:剩 ' + hintMenuN + ' 次';   // 半角冒号 + 两侧各一个空格
  }
  // 提示次数变动的统一出口：记住新值并立刻刷新菜单那一行
  function syncHintMenu() {
    hintMenuN = G ? G.hints : hintMenuN;
    updateMenus();
  }
  var MENU = [
    { label: '游戏(&G)', items: [
      // 前三项是「开新局」，一局在进行中（含过关等待下一关）就整项禁用
      { label: '单人(&S)', newgame: true, sub: [
        { label: '&Easy', accel: 'F1', act: function () { startGame('easy'); } },
        { label: '&Normal', accel: 'F2', locked: 'normal', act: function () { startGame('normal'); } },
        { label: '&Hard', accel: 'F3', locked: 'hard', act: function () { startGame('hard'); } }
      ] },
      // 双人模式网页端还没实现，整项暂时禁用（用户 2026-12-11 定）：na:true 让父项直接灰掉 ——
      // 悬停不展开子菜单、点击无反应、访问键与键盘 Enter 也都不生效。
      // 以后做出来了，把这两处 na 删掉，再把各自子项里的 na 换成 act 即可。
      { label: '2人合作(&T)', newgame: true, na: true, sub: [
        { label: '&Easy', na: true }, { label: '&Normal', na: true }, { label: '&Hard', na: true }
      ] },
      { label: '2人网路连线合作(&P)', newgame: true, na: true, sub: [
        { label: 'Server端', sub: [{ label: '&Easy', na: true }, { label: '&Normal', na: true }, { label: '&Hard', na: true }] },
        { label: 'Client端', na: true }
      ] },
      { sep: true },
      // 放弃在暂停中也能用（用户 2026-12-11 口径）：pauseOK 这个门就是「暂停中仍可用」
      { label: '放弃(&Q)', accel: 'F12', ingame: true, pauseOK: true, act: giveUp },
      { sep: true },
      { label: '结束离开(&X)', act: closeWindow }
    ] },
    { label: '设定(&S)', items: [
      { label: '提示', accel: 'F5', ingame: true, hintLabel: true, act: useHint },
      { label: '重新洗牌(&R)', accel: 'F6', ingame: true, shuffle: true, act: useShuffle },
      { label: '暂停(&P)', accel: 'F7', ingame: true, pauseOK: true, act: togglePause },
      { sep: true },
      { label: '音乐开关(&M)', check: function () { return Music.isEnabled(); }, act: function () {
          var on = !Music.isEnabled();
          Music.setEnabled(on);      // 关：立刻静音；开：随机换下一首从头播
          if (on && Music.state() === 'failed') {
            // 合成器真的起不来说明环境不支持（老浏览器 / 非安全上下文），如实告知一次
            dialog('音乐', '本机浏览器无法播放背景音乐：' + ((Music.error() && Music.error().message) || 'Web Audio 不可用')
              + '\n音效仍可正常使用。', [{ label: '確定' }]);
          }
          updateMenus();
        } },
      { label: '音效开关(&S)', check: function () { return soundOn; }, act: function () { soundOn = !soundOn; updateMenus(); } }
    ] },
    { label: '成绩记录(&R)', items: [
      { label: '查看榜单(&S)', accel: 'F9', act: showScores },
      { sep: true },
      { label: '观看网路排行榜(&L)', na: true }
    ] },
    { label: '关于(&A)', items: [
      { label: '游戏文字说明(&P)', act: function () { openHelp(); } },
      { label: '游戏图片说明(&P)', act: showHelpImg },
      { label: '作者(&A)', act: showAuthor }
    ] }
  ];

  // 菜单文字里 &X 的那个 X 用 .ak 包起来：下划线始终画（见 index.html 的 .ak 规则）
  function fillLabel(el, label) {
    var i = label.indexOf('&');
    if (i < 0) { el.appendChild(document.createTextNode(label)); return; }
    if (i > 0) el.appendChild(document.createTextNode(label.slice(0, i)));
    var ak = document.createElement('span');
    ak.className = 'ak';
    ak.textContent = label.charAt(i + 1);
    el.appendChild(ak);
    if (i + 2 < label.length) el.appendChild(document.createTextNode(label.slice(i + 2)));
  }

  function buildMenu() {
    var bar = document.getElementById('menubar');
    bar.innerHTML = '';
    MENU.forEach(function (m) {
      var top = document.createElement('div');
      top._label = m.label.replace('&', '');       // 纯文本口径（测试 / 调试用）
      fillLabel(top, m.label);
      var dd = document.createElement('div');
      dd.className = 'dropdown';
      renderItems(dd, m.items);
      top.appendChild(dd);
      // Win98：菜单在**按下**那一刻就展开（不等抬起）。抬起时指着哪一项就激活哪一项 ——
      // 这是鼠标「按下拖放」的菜单用法，靠 menuPress + 文件下方的 pointerup 一起完成
      top.onpointerdown = function (e) {
        if (e.button !== 0) return;
        if (e.target.closest('.dropdown')) return;    // 点在展开的菜单里（.dropdown 是 top 的子孙）不算按按钮
        e.preventDefault();
        if (top.classList.contains('open')) {     // 已经开着：再按一次收起（Win98 同）
          closeMenus();
          menuPress = { closed: true };
          return;
        }
        closeMenus();
        top.classList.add('open');
        slideShow(dd, 'down');
        menuPress = { dd: dd };
      };
      top.onmouseenter = function () {
        // 下拉菜单是按钮的子孙，从棋盘划进**已展开的**菜单也会走到这里；
        // 这时不能再关一次再开，否则整块菜单会把滑出动画从头放一遍
        if (top.classList.contains('open')) return;
        if (document.querySelector('#menubar > div.open')) { closeMenus(); top.classList.add('open'); slideShow(dd, 'down'); }
      };
      bar.appendChild(top);
    });
    // 只排除实际按钮和弹出层。菜单栏剩余的空白也属于菜单外。
    document.addEventListener('pointerdown', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      // 标题栏右键由 contextmenu 判断入口，这里不能提前清空菜单状态。
      if (e.button === 2 && t.closest('#app .title-bar')) return;
      if (t.closest('#menubar > div, #sysmenu')) return;
      closeMenus();
    }, true);
    // 按住菜单栏 → 拖到菜单项上 → 松手即激活（等同点击）。
    // 按下与抬起分属两个元素时浏览器不会给 item 发 click（click 落在共同祖先上），所以这里补一发
    document.addEventListener('pointerup', function (e) {
      var p = menuPress;
      menuPress = null;
      if (!p || !p.dd) return;
      var t = e.target;
      if (!t || !t.closest) return;
      var it = t.closest('.dropdown .item, #sysmenu .item');
      if (it) {
        if (it.classList.contains('disabled')) return;    // 禁用项：没反应，菜单留着
        it.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: e.clientX, clientY: e.clientY }));
        return;
      }
      if (t.closest('#menubar > div')) return;            // 手还在菜单按钮上：菜单留着
      closeMenus();                                       // 拖到菜单外松手：取消
    }, true);
    // 鼠标悬停接管键盘高亮：不然 ↑↓ 选中的那一项和鼠标指着的项会同时顶着蓝底。
    // 禁用项一样能被悬停选中（Win9x 里它只是「不能执行」，不是「不能选」）
    document.addEventListener('mouseover', function (e) {
      if (!kb.bar || !kb.open) return;
      var t = e.target;
      var it = t && t.closest ? t.closest('.item') : null;
      if (!it || it === kb.cur) return;
      kb.cur = it; kbPaint();
    }, true);
    updateMenus();
  }
  // ---------- 菜单的键盘导航（Win9x 口径）----------
  // 环：**系统菜单图标 = 菜单栏最左那一格**，和 游戏 / 设定 / 成绩记录 / 关于 一起参与左右循环。
  //   Alt 单独按 = 进出菜单栏焦点；Alt+字母 = 直接开那一栏（&G &S &R &A）；Alt+空格 = 系统菜单
  //   ↑↓ = 菜单栏里开当前栏（↑从末项起）/ 菜单里上下选（跳过分隔线与禁用项，到头即停）
  //   →  = 进子菜单；没有子菜单就切到右边一栏（最右绕回系统菜单）
  //   ←  = 退一层子菜单；在顶级就从左边那一栏进（最左那栏的左边就是系统菜单）
  //   Enter = 执行；开着的菜单里按字母 = 那一项的下划线访问键，直接执行
  //   Esc = 逐层退出：先收子菜单 → 再收下拉（回到菜单栏焦点）→ 再撤焦点
  var kb = { bar: false, top: 0, open: false, cur: null, sys: false };
  var altPending = false;          // 只按了 Alt、还没按别的键（keyup 时决定进/出菜单栏焦点）

  function kbTops() { return [].slice.call(document.querySelectorAll('#menubar > div')); }
  function kbIcoEl() { return appEl.querySelector('.title-bar-text .ico'); }
  function kbItemsIn(box) {
    return [].slice.call(box.children).filter(function (c) { return c.classList.contains('item'); });
  }
  function kbEnabled(list) {
    return list.filter(function (e) { return !e.classList.contains('disabled'); });
  }
  function kbSubOf(item) { return item.querySelector(':scope > .submenu'); }
  function kbTopByAccel(ch) {                    // 菜单栏某一栏的访问键（&G / &S / &R / &A）
    for (var i = 0; i < MENU.length; i++) {
      var m = MENU[i].label.match(/&(\w)/);
      if (m && m[1].toLowerCase() === ch) return i;
    }
    return -1;
  }
  function kbItemByAccel(box, ch) {              // 开着的菜单里按字母 → 那一项
    var list = kbItemsIn(box);
    for (var i = 0; i < list.length; i++) {
      var cfg = list[i]._cfg;
      if (!cfg || !cfg.label) continue;
      var m = cfg.label.match(/&(\w)/);
      if (m && m[1].toLowerCase() === ch && !list[i].classList.contains('disabled')) return list[i];
    }
    return null;
  }

  function kbPaint() {
    document.querySelectorAll('#menubar > div.kbsel').forEach(function (e) { e.classList.remove('kbsel'); });
    document.querySelectorAll('#menubar .item.kbsel, #sysmenu .item.kbsel').forEach(function (e) { e.classList.remove('kbsel'); });
    if (!kb.bar) return;
    // 系统菜单那一格（标题栏图标）在环上不画框，只算环里的一站
    if (kb.top >= 0) { var t = kbTops()[kb.top]; if (t) t.classList.add('kbsel'); }
    if (!kb.cur) return;
    kb.cur.classList.add('kbsel');
    // 子菜单开着的时候，上一级那一项保持选中（Win9x 就是这样：父项亮着，子菜单在右边展开）
    var host = kb.cur.parentNode && kb.cur.parentNode.closest ? kb.cur.parentNode.closest('.sub.subopen') : null;
    while (host) {
      host.classList.add('kbsel');
      host = host.parentNode && host.parentNode.closest ? host.parentNode.closest('.sub.subopen') : null;
    }
  }
  function kbReset() {
    kb.bar = false; kb.open = false; kb.cur = null; kbPaint();
  }
  // 鼠标点开的菜单也要能被键盘接管：没有任何 kb 状态时，按 DOM 现状补一份
  function kbAdopt(which) {
    if (kb.bar) return true;
    var tops = kbTops(), top = 0, box = null, i;
    if (sysMenu && sysMenu.classList.contains('on')) { top = -1; box = sysMenu; }
    else {
      for (i = 0; i < tops.length; i++) {
        if (tops[i].classList.contains('open')) { top = i; box = tops[i].querySelector('.dropdown'); break; }
      }
    }
    if (!box) return false;
    // 子菜单已经展开到第几层，就把高亮放进最里面那一层
    var host = box;
    for (var g = 0; g < 8; g++) {
      var open = host.querySelectorAll('.sub.subopen');
      if (!open.length) break;
      var deep = open[open.length - 1].querySelector('.submenu');
      if (!deep) break;
      host = deep;
    }
    kb.bar = true; kb.top = top; kb.open = true;
    var list = kbItemsIn(host);      // 禁用项也是合法的高亮对象（Win9x 不跳过）
    kb.cur = which === 'last' ? (list[list.length - 1] || null) : (list[0] || null);
    kbPaint();
    return true;
  }

  // 只收 DOM，不动 kb 状态（键盘换栏时要先收再开，走了 closeMenus 会把焦点一起丢掉）
  function closeMenuDom() {
    document.querySelectorAll('#menubar > div.open').forEach(function (d) { d.classList.remove('open'); });
    document.querySelectorAll('#menubar .sub').forEach(function (d) {
      // 菜单都收了，还挂着的 400ms 计时器也该掐掉，免得收掉之后又自己弹回来
      clearTimeout(d._holdT); clearTimeout(d._closeT);
      d.classList.remove('subopen');
    });
    if (sysMenu) sysMenu.classList.remove('on');
  }
  // 展开环上的某一格：top < 0 = 系统菜单；which 决定高亮落在首项还是末项
  function kbOpenTop(top, which) {
    var tops = kbTops();
    var box;
    if (top < 0) {
      var isDlg = modal.classList.contains('on');
      openSysMenuAtIcon(isDlg ? 'dlg' : 'app');   // 和鼠标点左上图标同一个位置、同一个弹出方向
      box = sysMenu;
    } else {
      closeMenuDom();
      tops[top].classList.add('open');
      slideShow(kbMenuOf(top), 'down');
      box = kbMenuOf(top);
    }
    kb.bar = true; kb.top = top; kb.open = true;
    var list = kbItemsIn(box);       // 禁用项也是合法的高亮对象（Win9x 不跳过）
    kb.cur = which === 'last' ? (list[list.length - 1] || null) : (list[0] || null);
    kbPaint();
  }
  function kbMenuOf(top) { return kbTops()[top].querySelector('.dropdown'); }
  function kbCloseToBar() {          // 收下拉、退回菜单栏焦点（栏还在，画选中圈）
    closeMenuDom();
    kb.open = false; kb.cur = null; kbPaint();
  }
  // 在当前这一层里上下挪：到上/下边缘就绕到另一端（用户 2026-12-11 定，改掉此前「到头即停」的口径）。
  // 分隔线不是 .item，不参与环；禁用项照样停上去（点击才不执行）
  function kbMoveItem(d) {
    if (!kb.cur) return;
    var list = kbItemsIn(kb.cur.parentNode);
    if (!list.length) return;
    var i = list.indexOf(kb.cur);
    if (i < 0) return;
    var j = (i + d + list.length) % list.length;
    kb.cur = list[j]; kbPaint();
  }
  function kbInSub() {
    var p = kb.cur && kb.cur.parentNode;
    return !!(p && p.classList.contains('submenu'));
  }
  // 只在菜单栏上挪选中格（不展开）：环 = [系统菜单(-1), 0..n-1]，两头都真循环。
  // 循环口径（用户 2026-12-11 第二轮定）：最右一栏再往右 = **回系统菜单那一格**
  //（原先绕回第一栏）；系统菜单格再往左 = 回到最后一栏。
  function kbMoveTop(d) {
    var n = kbTops().length;
    var i = kb.top + d;
    if (i > n - 1) i = -1;
    else if (i < -1) i = n - 1;
    if (i === kb.top) return;
    kb.top = i; kb.cur = null; kbPaint();
  }
  function kbLeft() {
    if (!kb.open) { kbMoveTop(-1); return; }
    if (kbInSub()) {                 // 立刻关掉这层子菜单，停在父项上
      var sub = kb.cur.parentNode;   // .submenu（subopen 挂在它的父节点 .item.sub 上）
      sub.parentNode.classList.remove('subopen');
      kb.cur = sub.parentNode; kbPaint(); return;
    }
    if (kb.top < 0) { kbOpenTop(kbTops().length - 1, 'last'); return; }   // 系统菜单格的左边 = 绕到最后一栏
    kbOpenTop(kb.top - 1, 'first');  // 第一栏的左边 = 系统菜单
  }
  function kbRight() {
    if (!kb.open) { kbMoveTop(1); return; }
    if (!kbInSub() && kb.cur && kbSubOf(kb.cur) && !kb.cur.classList.contains('disabled')) {    // 进子菜单
      var sm = kbSubOf(kb.cur);
      var kids = kbEnabled(kbItemsIn(sm));
      if (!kids.length) return;      // 整层都禁用（Win32 里这种子菜单根本展不开）
      kb.cur.classList.add('subopen');
      slideShow(sm, 'right');
      kb.cur = kids[0]; kbPaint();
      return;
    }
    var n = kbTops().length;
    var next = kb.top + 1;
    if (next >= n) next = -1;        // 最右一栏（关于）的右边 = 系统菜单那一格（用户 2026-12-11 定）
    kbOpenTop(next, 'first');
  }
  function kbEnter() {
    if (!kb.open) { kbOpenTop(kb.top, 'first'); return; }   // 菜单栏上按 Enter = 展开这一栏
    if (!kb.cur) return;
    if (kb.cur.classList.contains('disabled')) return;      // 禁用项：不执行、也不收菜单
    if (kbSubOf(kb.cur)) { kbRight(); return; }     // 子菜单项：Enter == →
    kb.cur.click();                                 // 走鼠标同一条路（内部 closeMenus → kbReset）
    kbReset();
  }
  function kbEscape() {
    if (kb.open) {
      if (kbInSub()) {               // 从最里层子菜单退一层
        var sub = kb.cur.parentNode;
        sub.parentNode.classList.remove('subopen');
        kb.cur = sub.parentNode; kbPaint(); return;
      }
      kbCloseToBar(); return;
    }
    if (kb.bar) { kbReset(); return; }
    // 鼠标开着菜单（还没有 kb 状态）时也一层层收：先收最里面的子菜单，再收下拉
    var subs = document.querySelectorAll('#menubar .sub.subopen');
    if (subs.length) { subs[subs.length - 1].classList.remove('subopen'); return; }
    closeMenus();
  }

  function closeMenus() {
    closeMenuDom();
    kbReset();
  }

  // 二级菜单延迟：Win98 的菜单不会一划到就弹，要停住约 400ms
  var SUBMENU_DELAY = 400;

  // ---------- 菜单滑出：一条时间线同时写 transform 与 clip-path ----------
  // 原先用 CSS animation 同时animate这两个属性，但 transform 归合成器、clip-path 归主线程，
  // 两者会错一两帧：错帧时「裁窗口」跑在「内容」前面，菜单上沿 / 左沿就会闪出一块空洞
  // （用户 2026-12-11 报的「弹出时最上边或最左边有时候消失一块」，刷新随机复现）。
  // 现在每帧把两个属性一起写进内联样式，绘制一定取自同一份样式，不可能错位。
  var SLIDE_MS = 150;

  function slideClear(el) {
    if (el._slide) return;                            // 已经在跑新的滑出了，别动它的样式
    if (el._raf) { cancelAnimationFrame(el._raf); el._raf = 0; }
    el.style.transform = '';
    el.style.clipPath = '';
  }

  function slideFrame(el) {
    var s = el._slide;
    if (!s) return;
    var p = (Date.now() - s.t0) / SLIDE_MS;
    if (p >= 1) {
      // 收尾：先落一帧「完全打开」（inset 给负值，连外部投影一起放出来），再等两帧撤掉内联样式。
      // 这样即使浏览器晚一帧才重绘，那一帧看到的也是整块菜单，不会留下削掉一条边的旧画面
      el._slide = null;
      el.style.transform = 'none';
      el.style.clipPath = 'inset(-6px)';
      el._raf = requestAnimationFrame(function () {
        el._raf = requestAnimationFrame(function () { slideClear(el); });
      });
      return;
    }
    if (p < 0) p = 0;
    var q = ((1 - p) * 100).toFixed(3);
    if (s.dir === 'down') {
      el.style.transform = 'translateY(-' + q + '%)';
      el.style.clipPath = 'inset(' + q + '% 0 0 0)';
    } else if (s.dir === 'right') {
      el.style.transform = 'translateX(-' + q + '%)';
      el.style.clipPath = 'inset(0 0 0 ' + q + '%)';
    } else {
      el.style.transform = 'translate(-' + q + '%,-' + q + '%)';
      el.style.clipPath = 'inset(' + q + '% 0 0 ' + q + '%)';
    }
    el._raf = requestAnimationFrame(function () { slideFrame(el); });
  }

  // dir：down（一级下拉）/ right（子菜单）/ diag（系统菜单右键、Alt+空格）；点图标开的那次传 down
  function slideShow(el, dir) {
    if (!el) return;
    if (el._raf) { cancelAnimationFrame(el._raf); el._raf = 0; }
    el._slide = { dir: dir, t0: Date.now() };
    slideFrame(el);          // 立刻落到第 0 帧，避免先闪一下完整菜单
  }

  function renderItems(parent, items) {
    items.forEach(function (it) {
      if (it.sep) { var s = document.createElement('div'); s.className = 'sep'; parent.appendChild(s); return; }
      var el = document.createElement('div');
      el.className = 'item' + (it.sub ? ' sub' : '') + (it.bold ? ' bold' : '');
      var left = document.createElement('span');
      left.className = 'lbl';
      // 文案会变的项（现在的「提示:剩 N 次」）留一份标签节点，交给 updateMenus 每次重写
      if (it.hintLabel) { el._lbl = left; left.textContent = hintMenuText(); }
      else fillLabel(left, it.label);
      if (it.check) {
        var c = document.createElement('span');
        c.className = 'check';
        el.appendChild(c);
        el._check = c;
      }
      // 左图标槽（系统菜单「关闭」的叉号在用）
      if (it.glyph) {
        var g = document.createElement('span');
        g.className = 'glyph ' + it.glyph;
        el.appendChild(g);
      }
      el.appendChild(left);
      if (it.accel) {
        // Win32 的快捷键单独占一列、右对齐贴菜单右沿，不跟标签连着排
        var acc = document.createElement('span');
        acc.className = 'accel';
        acc.textContent = it.accel;
        el.appendChild(acc);
      }
      if (it.sub) {
        var sm = document.createElement('div');
        sm.className = 'submenu';
        renderItems(sm, it.sub);
        el.appendChild(sm);
        // 悬停在父项上停住 400ms 才展开；子菜单是 el 的子节点，鼠标移进子菜单不会触发 el 的 mouseleave。
        // 关也慢半拍：落到上级折叠菜单以外的任何地方，同样等 400ms 再收（Win98 的菜单都这样）
        el.onmouseenter = function () {
          clearTimeout(el._closeT);
          if (el.classList.contains('disabled')) return;
          clearTimeout(el._holdT);
          el._holdT = setTimeout(function () {
            // 已经展开就别再播一遍滑出（从子菜单 / 菜单外划回父项时会走到这里）
            if (el.classList.contains('subopen')) return;
            el.classList.add('subopen'); slideShow(sm, 'right');
          }, SUBMENU_DELAY);
        };
        el.onmouseleave = function (e) {
          clearTimeout(el._holdT);
          clearTimeout(el._closeT);
          // 移回同一个折叠菜单里的别处（兄弟项）→ 立刻收，交给兄弟项自己的计时器；
          // 落到菜单外 → 也等 400ms
          if (e.relatedTarget && el.parentNode && el.parentNode.contains(e.relatedTarget)) {
            el.classList.remove('subopen');
            return;
          }
          el._closeT = setTimeout(function () { el.classList.remove('subopen'); }, SUBMENU_DELAY);
        };
        el.onclick = function (e) {
          e.stopPropagation();
          if (el.classList.contains('disabled')) return;
          clearTimeout(el._holdT);
          clearTimeout(el._closeT);
          // 已经展开时再点父项：Win98 里没反应，不会把子菜单收掉
          var was = el.classList.contains('subopen');
          el.classList.add('subopen');
          if (!was) slideShow(sm, 'right');
        };
      } else {
        el.onclick = function (e) {
          e.stopPropagation();
          if (el.classList.contains('disabled')) return;
          closeMenus();
          // 系统菜单的「移动」要用落点坐标当抓取点，所以把事件透传下去
          if (it.act) it.act(e);
        };
      }
      el._cfg = it;
      parent.appendChild(el);
    });
  }

  function updateMenus() {
    var live = !!G && G.state === 'playing';
    var paused = live && scene === 'paused';
    var playing = live && scene === 'playing';
    // 一局还没结束（进行中 / 过关等确认）：游戏菜单前三项禁用
    var inGame = !!G && (G.state === 'playing' || G.state === 'clear');
    document.querySelectorAll('#menubar .item').forEach(function (el) {
      var it = el._cfg;
      if (!it) return;
      var dis = false;
      if (it.na) dis = true;
      if (it.locked && !diffUnlocked(it.locked)) dis = true;
      // 主界面（没有在打的这一局）时，放弃 / 提示 / 洗牌 / 暂停一律禁用。
      // 忠实版例外：暂停中「提示」「重新洗牌」照原版的 bug 保持可用（见 FEATURES.pauseMenuActions）
      if (it.hintLabel || it.shuffle) dis = !canUseTool();
      else if (it.ingame && !playing) dis = true;
      if (it.newgame && inGame) dis = true;
      // 「暂停/取消暂停」在暂停状态下仍可用；「放弃」也一样（暂停不该挡住放弃）
      if (it.pauseOK) dis = !(live && (playing || paused)) || (!!pending && it.act === togglePause);
      el.classList.toggle('disabled', dis);
      // 提示次数用完：该项置灰（原版 0x486bfe / 0x4a1fb0 都是 `hints<=0 → Enabled=0`，
      // F5 这种菜单加速键在 Win32 里同样不会发给禁用项，所以热键也一起哑掉）
      if (it.hintLabel) {
        if (el._lbl) el._lbl.textContent = hintMenuText();
        if (G && G.hints <= 0) el.classList.add('disabled');
      }
      // 增强版：生命用完就把「重新洗牌」也置灰（忠实版留着，按下去是自杀）
      if (it.shuffle && FEATURES.shuffleLockedAtZero && G && G.lives <= 0) el.classList.add('disabled');
      if (it.check && el._check) el._check.classList.toggle('on', !!it.check());
    });
  }

  // ---------- 动作 ----------
  // 增强版：提示高亮要一直亮着，而每次消除后盘面都按关卡规则重排，
  // 所以得把提示的两个下标跟着 moves 挪到新位置；哪一张已经不在了就整组清掉。
  function remapHint(moves) {
    if (!G.lastHint) return;
    // 组合关先移行后移列。每轴同时搬动，不能把两趟压到同一张下标表。
    var horizontal = {}, vertical = {};
    moves.forEach(function (m) {
      var axis = m.from % G.cols === m.to % G.cols ? vertical : horizontal;
      axis[m.from] = m.to;
    });
    function dest(i) {
      if (horizontal[i] !== undefined) i = horizontal[i];
      return vertical[i] === undefined ? i : vertical[i];
    }
    var a = dest(G.lastHint[0]), b = dest(G.lastHint[1]);
    // 仍追踪原牌，被阻断的阶段暂时不显示，恢复可连时重新亮起。
    G.lastHint = [a, b];
    G.hintPair = L.connect(G.grid, G.cols, G.rows, a, b) ? G.lastHint : null;
  }

  function canUseTool() {
    return G && G.state === 'playing' && !pending &&
      (scene === 'playing' || (scene === 'paused' && FEATURES.pauseMenuActions));
  }

  function useHint() {
    advanceClock();
    if (!canUseTool() || G.hints <= 0) return;
    // 0x486a90 先扣次数。旧提示首列筛掉所有候选时保留原高亮，不重播提示音。
    var original = EDITION === 'faithful';
    if (original) { G.hints--; syncHintMenu(); }
    var pair = L.hintPair(G.grid, G.cols, G.rows, G.lastHint);
    if (!pair) {
      if (!original) dialog('提示', '目前没有可以消除的牌组。', [{ label: '確定' }]);
      return;
    }
    if (scene === 'paused') pauseRevealed = true;
    if (!original) { G.hints--; syncHintMenu(); }
    G.hintPair = pair;
    G.lastHint = pair;
    sfx('hint');
    // 原版没有提示超时定时器：忠实版的高亮留到下一次 Judge（点了第二张牌）由 ClearSel(3) 清掉，
    // 增强版则一直留到被提示的牌真的被消掉，所以两边都不用定时器自动清除。
  }

  // 重新洗牌：原版 0x485a30 —— 一进来就播 402，然后生命 -1；扣成负数（本来是 0）就播 401、
  // 弹一个只有「已無牌可消除，遊戲結束。」的殘局框（0x485b7c，**没有**结算明细、也不加生命分），
  // 直接进成绩登记。生命还是 ≥0 才真的洗牌（洗到有解为止）。
  // 2026-12-11 用户口径（有意偏离原版）：生命已经是 0（没有洗牌次数）时不再播 402，
  // 直接走殘局；忠实版连 401 也不播（整段静音），增强版才补一声 game over（FEATURES.shuffleDeathSfx）。
  function useShuffle() {
    advanceClock();
    if (!canUseTool()) return;
    // 忠实版：暂停中洗牌照原版生效，同时把盘面重画出来（计时器仍然停着）
    if (scene === 'paused' && FEATURES.pauseMenuActions) pauseRevealed = true;
    if (FEATURES.shuffleLockedAtZero && G.lives <= 0) return;   // 增强版：生命用完，这一项是灰的
    if (G.lives <= 0) {
      G.lives -= 1;                                             // 照样扣成 -1（生命格反正不画）
      gameOver('已無牌可消除，遊戲結束。', true, !FEATURES.shuffleDeathSfx);
      return;
    }
    sfx('shuffle');
    G.lives -= 1;
    G.grid = L.reshuffle(G.grid, G.cols, G.rows);
    G.selected = null; G.hintPair = null; G.lastHint = null; pending = null;
    updateMenus();
  }

  function togglePause() {
    advanceClock();
    if (pending || !G || G.state !== 'playing') return;
    last = Math.floor(performance.now());
    scene = scene === 'paused' ? 'playing' : 'paused';
    pauseRevealed = false;   // 每次进/出暂停都回到「暂停页盖住盘面」的初始状态
    // 原版暂停/取消暂停两个方向都播 500.wav（0x4875ea 进暂停、0x4876f8 退出暂停，同一过程 0x4874c0）
    sfx('pause');
    if (FEATURES.pauseMusic) {
      if (scene === 'paused') Music.pause(); else Music.resume();
    }
    updateMenus();
  }

  // 放弃 = 直接结束本局：原版没有说话框（三种结束文案里没有「放弃」这一条），
  // 也不进成绩登记，点了就回主界面。菜单项 F12 与热键走同一个函数。
  function giveUp() {
    if (!G || G.state !== 'playing') return;
    stopDemo();
    if (scene === 'paused' && FEATURES.pauseMusic) Music.resume();
    pending = null;
    G = null;
    pauseRevealed = false;
    scene = 'title';
    updateMenus();
  }

  // 「游戏文字说明」：原版这里是 ShellExecute 打开安装目录里的 KAWAI30.CHM —— hh.exe 另开一扇
  // 独立的帮助窗，游戏照常能玩，**不是** VB 的 MsgBox。移植版不再弹浏览器窗口（会被拦、也逃出
  // 「一个文件一扇窗」的隐喻）：这扇窗就长在本页里（index.html 的 #helpWin），默认贴屏幕右边、
  // 可拖可关，标题栏和 ✕ 与主窗完全同一套样式（98.css .window + 共用规则）。
  // 目录取自 CHM 的 .hhc，正文是里面那 12 页原件（Big5 已在构建期转成 UTF-8、截图内联），
  // 页内站内链接通过 postMessage('chm|文件名') 回来换页。
  var helpTreeEl = document.getElementById('helpTree');
  var helpFrame = document.getElementById('helpFrame');
  var helpSide = document.getElementById('helpSide');
  var helpOff = { x: 0, y: 0 };
  var HELP_SCALE = 1;                  // fit() 写入：物理像素档（手机）下整扇窗跟着缩，桌面恒 1
  var helpData = null, helpCur = null, helpFlat = [], helpBuilt = false;

  function helpByLocal(local) {
    for (var i = 0; i < helpFlat.length; i++) if (helpFlat[i].l === local) return helpFlat[i];
    return null;
  }

  function renderHelp() {
    helpTreeEl.innerHTML = '';
    helpFlat = [];
    (function walk(list, depth) {
      for (var i = 0; i < list.length; i++) {
        var n = list[i];
        var row = document.createElement('div');
        row.className = 'help-node' + (helpCur === n ? ' sel' : '');
        row.style.paddingLeft = (depth * 14 + 1) + 'px';
        var hasKids = !!(n.c && n.c.length);
        var box = document.createElement('span');
        if (hasKids) {
          box.className = 'help-box p' + (n._open ? ' open' : '');
          box.onclick = (function (node) {
            return function (e) { e.stopPropagation(); node._open = !node._open; renderHelp(); };
          })(n);
        } else {
          box.className = 'help-gap';
        }
        row.appendChild(box);
        var ic = document.createElement('span');
        ic.className = 'help-ic ' + (hasKids ? 'bk' : 'pg');
        row.appendChild(ic);
        var lb = document.createElement('span');
        lb.textContent = n.n;
        row.appendChild(lb);
        row.onclick = (function (node) { return function () { helpSelect(node); }; })(n);
        row.ondblclick = (function (node) {
          return function () { if (node.c && node.c.length) { node._open = !node._open; renderHelp(); } };
        })(n);
        helpTreeEl.appendChild(row);
        helpFlat.push(n);
        if (hasKids && n._open) walk(n.c, depth + 1);
      }
    })(helpData.toc, 0);
    var sel = helpTreeEl.querySelector('.help-node.sel');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  }

  function helpSelect(n) {
    if (!n) return;
    helpCur = n;
    renderHelp();
    if (!n.l || !helpData.pages[n.l]) return;
    var page = helpData.pages[n.l];
    if (typeof page === 'string') { helpFrame.srcdoc = page; return; }
    // --gz=help 构建里正文是 {"gz":...}，由加载器异步还原成字符串。
    // 正常在打开说明窗之前就完成了；万一抢在前面，等 __HELP_READY 再填。
    if (page && page.gz) {
      Promise.resolve(window.__HELP_READY || window.__BOOT_READY).then(function () {
        if (helpCur === n && typeof helpData.pages[n.l] === 'string') {
          helpFrame.srcdoc = helpData.pages[n.l];
        }
      }).catch(function () {
        if (helpCur === n) helpFrame.srcdoc = '<meta charset="utf-8"><p>说明档解压失败，请使用未压缩版。</p>';
      });
    }
  }

  function openHelp() {
    var d = A.help;
    if (!d || !d.toc || !d.pages) {
      dialog('游戏文字说明', '缺少说明档素材（extracted/chm）。', [{ label: '確定' }]);
      return;
    }
    helpData = d;
    if (!helpBuilt) {
      // 目录项补上 id / 深度 / 父项（_open 默认全展开 —— 原 .hhc 在 hh.exe 里就是全展开的）
      var seq = 0;
      (function prep(list, depth, parent) {
        for (var i = 0; i < list.length; i++) {
          var n = list[i];
          n.id = ++seq; n._d = depth; n._p = parent; n._open = true;
          if (n.c && n.c.length) prep(n.c, depth + 1, n);
        }
      })(d.toc, 0, null);
      document.getElementById('helpTitle').textContent = d.title;
      var ico = document.getElementById('helpIco');
      if (A.ico) ico.src = A.ico; else ico.style.display = 'none';
      helpBuilt = true;
    }
    if (helpEl.hidden) {
      helpEl.hidden = false;
      // 默认位置：贴屏幕右边 12px、竖直居中（视口太小就从 12px 起，别掉到负坐标里）。
      // 手机档整扇窗被缩过，排版尺寸要乘 HELP_SCALE 才是屏幕上的实际大小
      var w = helpEl.offsetWidth * HELP_SCALE, h = helpEl.offsetHeight * HELP_SCALE;
      helpOff.x = Math.max(0, Math.round(window.innerWidth - w - 12));
      helpOff.y = Math.max(0, Math.round((window.innerHeight - h) / 2));
      applyOff(helpEl, helpOff);
      renderHelp();
      helpSelect(helpByLocal(d.start) || d.toc[0]);
    }
    // 新窗口起来就是前台窗口（Win32 同样口径）：主窗标题栏转灰
    front = 'help';
    syncFocus();
  }

  function closeHelp() {
    if (helpEl.hidden) return;
    helpEl.hidden = true;
    if (front === 'help') front = 'app';
    syncFocus();
  }

  // 键位照 Win98 TreeView：↑↓ 走可见项，←→ 折叠/展开（折叠时 → 进第一项），Home/End 两端
  function helpKey(e) {
    if (!helpCur) return;
    var i = helpFlat.indexOf(helpCur), k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); if (i < helpFlat.length - 1) helpSelect(helpFlat[i + 1]); }
    else if (k === 'ArrowUp') { e.preventDefault(); if (i > 0) helpSelect(helpFlat[i - 1]); }
    else if (k === 'ArrowRight') {
      e.preventDefault();
      if (helpCur.c && helpCur.c.length) {
        if (helpCur._open) helpSelect(helpCur.c[0]);
        else { helpCur._open = true; renderHelp(); }
      }
    } else if (k === 'ArrowLeft') {
      e.preventDefault();
      if (helpCur.c && helpCur.c.length && helpCur._open) { helpCur._open = false; renderHelp(); }
      else if (helpCur._p) helpSelect(helpCur._p);
    } else if (k === 'Home') { e.preventDefault(); helpSelect(helpFlat[0]); }
    else if (k === 'End') { e.preventDefault(); helpSelect(helpFlat[helpFlat.length - 1]); }
  }

  (function initHelpWin() {
    // 标题栏拖动：与主窗同一个 bindDrag；这扇窗按 1x 渲染，位移直接是屏幕像素
    bindDrag(document.getElementById('helpBar'), helpEl, helpOff, viewBounds, function () { return 1; });
    document.getElementById('helpClose').onclick = closeHelp;
    // 两栏之间的隔条可以拖，宽度夹在 120px 与「窗宽 - 260px」之间
    var split = document.getElementById('helpSplit');
    split.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
      var move = function (ev) {
        var left = helpSide.getBoundingClientRect().left;
        // 屏幕坐标 → 窗内坐标：整扇窗在物理像素档下被缩过，要除回去
        var w = Math.max(120, Math.min((ev.clientX - left) / HELP_SCALE, helpEl.offsetWidth - 260));
        helpSide.style.width = w + 'px';
      };
      var up = function () {
        split.removeEventListener('pointermove', move);
        split.removeEventListener('pointerup', up);
        split.removeEventListener('pointercancel', up);
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', up);
      split.addEventListener('pointercancel', up);
    });
    // 正文里的站内链接：由构建期写好的 onclick 发 postMessage 回来（iframe 不做真跳转）
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (typeof d === 'string' && d.indexOf('chm|') === 0 && !helpEl.hidden) {
        var n = helpByLocal(d.slice(4));
        if (n) helpSelect(n);
      }
    });
    // 焦点在正文 iframe 里时：Esc 也要能关窗，点正文也要把这扇窗升到前面
    //（srcdoc 与宿主同源，能挂上；万一挂不上就不影响阅读）
    helpFrame.addEventListener('load', function () {
      var doc;
      try { doc = helpFrame.contentDocument; } catch (err) { return; }
      if (!doc) return;
      doc.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        closeHelp();
      }, true);
      doc.addEventListener('pointerdown', function () {
        // 点正文 = 点这扇窗：窗口升到前面；顺手把「页面有焦点」补上（iframe 拿焦点时宿主 window 会收 blur）
        pageActive = true; deskActive = true;
        if (modal.classList.contains('on')) { syncFocus(); return; }
        front = 'help'; syncFocus();
      }, true);
    });
  })();
  // 「游戏图片说明」：原版就是一个只贴图的模态窗体（资源 0x23ED1 = 640×376 的 GIF）。
  // 这里把那张原件整张贴满客户区：没有提示文字、没有按钮、四周不留任何内边距。
  // 关闭走标题栏 ✕ / Esc —— activateLast() 找不到按钮时直接 closeModal()。
  function showHelpImg() {
    if (pending) return;
    var html = A.helpdiag
      ? '<img src="' + A.helpdiag + '" width="640" height="376" alt="">'
      : '<div class="dlg-text">缺少图片素材 help_diagram.gif</div>';
    open(shell('游戏图片说明', html, 'dlg-pic'), null);
  }
  // 「作者」：原版就是一个只贴开屏图（资源 splash_cps.gif，370×360）的模态窗体，
  // 与「游戏图片说明」同一套版式 —— 整张图贴满客户区，无文案、无按钮、无内边距。
  function showAuthor() {
    if (pending) return;
    var html = A.splash
      ? '<img src="' + A.splash + '" width="370" height="360" alt="">'
      : '<div class="dlg-text">缺少图片素材 splash_cps.gif</div>';
    open(shell('作者', html, 'dlg-pic'), null);
  }

  // ---------- 输入 ----------
  function toLogical(e) {
    var r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
  }
  var lastDown = { t: 0, idx: -2 };
  cv.addEventListener('mousedown', function (e) {
    if (modal.classList.contains('on')) return;
    var p = toLogical(e);
    if (scene !== 'playing' || !G || G.state !== 'playing') return;
    if (e.button === 2) {
      // 右键 = 取消当前选择 + 取消音（原版 0x49dcc3：sel1>0 才动作，清空后播 201）
      if (G.selected !== null) { sfx('cancel'); G.selected = null; }
      return;
    }
    if (e.button !== 0) return;
    var idx = cellAt(p.x, p.y);
    // 双击的第二击要吞掉：Windows 在 GetDoubleClickTime()（默认 500ms）内、同一位置
    // 发的是 WM_LBUTTONDBLCLK 而非 WM_LBUTTONDOWN，原版 DblClick 没有处理器（空桩 0x4020c8）。
    var now = performance.now();
    if (idx >= 0 && idx === lastDown.idx && now - lastDown.t < 500) return;
    lastDown = { t: now, idx: idx };
    clickCell(idx);
  });
  cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // 模态框的系统菜单、默认动作、取消动作及 Tab 循环，都只在当前窗口内生效。
  function dialogKey(e) {
    var key = e.key;
    if (sysMenu.classList.contains('on')) {
      e.preventDefault();
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        if (kb.open) kbMoveItem(key === 'ArrowUp' ? -1 : 1);
        else kbAdopt(key === 'ArrowUp' ? 'last' : 'first');
      } else if (key === 'Enter' && kb.open) kbEnter();
      else if (/^[a-z]$/i.test(key)) {
        var hit = kbItemByAccel(sysMenu, key.toLowerCase());
        if (hit) hit.click();
      }
      return;
    }
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && document.activeElement.closest('.dlg-btns')) {
      var buttons = Array.from(dlg.querySelectorAll('.dlg-btns button:enabled'));
      if (buttons.length > 1) {
        e.preventDefault();
        var step = key === 'ArrowRight' ? 1 : -1;
        buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
      }
    } else if (key === 'Tab') {
      e.preventDefault();
      var controls = Array.from(dlg.querySelectorAll('input,button')).filter(function (b) {
        return !b.disabled && b.tabIndex >= 0;
      });
      if (!controls.length) { focusDialog(); return; }
      var i = controls.indexOf(document.activeElement);
      if (i === -1 && e.shiftKey) i = 0;
      controls[(i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
    } else if (key === 'Escape') {
      e.preventDefault(); if (!e.repeat) activateLast();
    } else if (key === 'Enter') {
      e.preventDefault();
      var target = document.activeElement;
      var action = dlg.contains(target) && target.matches('button') ? target : modalDefault;
      if (action && !e.repeat) action.click();
    } else if (e.altKey && /^[nd]$/i.test(key)) {
      e.preventDefault();
      var control = dlg.querySelector(key.toLowerCase() === 'n' ? '#pname' : '#clr');
      if (control && !e.repeat) {
        if (control.id === 'pname') control.focus(); else control.click();
      }
    } else if (Object.hasOwn(KEYMAP, key)) e.preventDefault();
  }

  var KEYMAP = {
    F1: function () { startGame('easy'); },
    F2: function () { startGame('normal'); },
    F3: function () { startGame('hard'); },
    F5: useHint,
    F6: useShuffle,
    F7: togglePause,
    F9: showScores,
    F12: giveUp
  };
  window.addEventListener('keydown', function (e) {
    // 窗口没聚焦（点了青绿桌面 / 页面本身失焦）：我们把住的这些键**全部还给浏览器** ——
    // F5 刷新、Alt+← 后退、方向键滚动、Enter 点焦点元素、Esc 停止载入，一个都不拦
    if (!activeWindow()) { altPending = false; return; }
    // 说明档窗口拿着焦点时：Esc 关它、方向键在目錄树里走，游戏快捷键（含 Alt 菜单栏）一律不响应
    if (activeWindow() === 'help') {
      altPending = false;
      if (e.key === 'Escape') { e.preventDefault(); closeHelp(); return; }
      helpKey(e);
      return;
    }
    if (e.key !== 'Alt') altPending = false;

    // Alt+空格 = 打开最上层窗口的系统菜单（模态框开着就给模态框，否则给主窗）
    if (e.altKey && (e.key === ' ' || e.code === 'Space')) {
      e.preventDefault();
      openSysMenuTop();
      return;
    }
    // 单独按下的 Alt：等 keyup 再决定进/出菜单栏焦点（Alt+字母 走下面那条）。
    // preventDefault 是必须的 —— 否则浏览器会把这一下 Alt 当成「把焦点收进自己的菜单/工具栏」，
    // 之后的方向键全被浏览器吃掉，页面里的菜单导航就废了
    if (e.key === 'Alt') {
      e.preventDefault();
      altPending = true;
      return;
    }

    // 菜单开着时 Esc 只收菜单：Win9x 里键先被菜单循环吃掉，不会传到对话框
    //（否则「Alt+空格 开系统菜单 → Esc」会把模态框一起关掉）
    if (e.key === 'Escape' &&
        (sysMenu.classList.contains('on') || kb.open || document.querySelector('#menubar > div.open'))) {
      e.preventDefault();
      if (sysMenu.classList.contains('on') && modal.classList.contains('on')) closeMenus();
      else kbEscape();
      return;
    }

    if (modal.classList.contains('on')) {
      if (!e.isComposing) dialogKey(e);
      return;
    }

    // Alt+字母 = 菜单栏的访问键；不匹配的也吞掉（否则 Edge 会把 Alt+D / Alt+E 抢去做地址栏和菜单）
    if (e.altKey && /^[a-z]$/i.test(e.key)) {
      e.preventDefault();
      var t = kbTopByAccel(e.key.toLowerCase());
      if (t >= 0) kbOpenTop(t, 'first');
      return;
    }
    // Alt+← / → 在桌面程序里什么都不做，这里也别让它变成「后退/前进」把一局弄丢
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); return;
    }

    // 菜单栏 / 菜单的键盘导航（Alt 进入后一直归菜单，不再落到游戏快捷键上）。
    // 鼠标点开的菜单也在这里被接管 —— 先把 DOM 现状补成 kb 状态
    var adopted = false;
    if (!kb.bar && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' || e.key === 'Enter' || /^[a-z]$/i.test(e.key))) {
      adopted = kbAdopt(e.key === 'ArrowUp' ? 'last' : 'first');
    }

    if (kb.bar) {
      var k = e.key;
      if (k === 'ArrowLeft') { e.preventDefault(); kbLeft(); return; }
      if (k === 'ArrowRight') { e.preventDefault(); kbRight(); return; }
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        // 刚接过鼠标开着的菜单：这一下只是把高亮放上去，不再多走一格
        if (adopted) return;
        if (!kb.open) kbOpenTop(kb.top, k === 'ArrowUp' ? 'last' : 'first');
        else kbMoveItem(k === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (k === 'Enter') { e.preventDefault(); if (!adopted) kbEnter(); return; }
      if (k === 'Escape') { e.preventDefault(); kbEscape(); return; }
      // 访问键：开着的菜单里按字母 = 那一项（Win9x 同）：子菜单项展开、普通项直接执行
      if (/^[a-z]$/i.test(k) && kb.open && kb.cur) {
        var hit = kbItemByAccel(kb.cur.parentNode, k.toLowerCase());
        if (hit) {
          e.preventDefault();
          kb.cur = hit; kbPaint();
          if (kbSubOf(hit)) kbRight(); else { hit.click(); kbReset(); }
          return;
        }
      }
      // 菜单栏已经有焦点（Alt 进来的）时，单按字母就是那一栏的访问键 —— Win9x 不必再按住 Alt
      if (!kb.open && /^[a-z]$/i.test(k)) {
        var ti = kbTopByAccel(k.toLowerCase());
        if (ti >= 0) { e.preventDefault(); kbOpenTop(ti, 'first'); return; }
      }
      return;      // 菜单焦点期间别的键不往游戏里送
    }

    if (Object.hasOwn(KEYMAP, e.key)) {
      e.preventDefault();
      if (!e.repeat) KEYMAP[e.key]();
    }
    else if (e.key === 'Escape') { closeMenus(); }
    else if (e.key === ' ' && scene === 'playing') { e.preventDefault(); if (!e.repeat) togglePause(); }
  });

  // 只按了一下 Alt（中间没夹别的键）才进出菜单栏焦点，Alt+字母 / Alt+空格 不算
  window.addEventListener('keyup', function (e) {
    if (e.key !== 'Alt') return;
    e.preventDefault();                // 同上：别让浏览器把这一下当成菜单激活
    var was = altPending; altPending = false;
    if (!was || activeWindow() !== 'app' || modal.classList.contains('on')) return;
    // 菜单开着时按 Alt = 直接把菜单收掉（Win98 同：菜单循环吃掉这一下，退出菜单，焦点也不留在菜单栏）
    if (kb.open || (sysMenu && sysMenu.classList.contains('on')) ||
        document.querySelector('#menubar > div.open')) { closeMenus(); return; }
    if (kb.bar) kbReset();                                  // 再按一次 = 退出菜单栏焦点
    else {
      closeMenuDom();                                       // 鼠标开着菜单时按 Alt：先收起，再挂菜单栏焦点
      kb.bar = true; kb.top = 0; kb.open = false; kb.cur = null; kbPaint();
    }
    window.focus();                                         // 焦点若已被浏览器收走，要回来
  });

  // ---------- UI 字体：宋体点阵只在「Windows + 有效字号 ≤16px」时成立 ----------
  // SimSun 自带 12…16px 的内嵌点阵，浏览器在 Windows 上按这些尺寸取点阵来画，才是原版
  // 那种硬边宋体。离开这两个条件就一点都不剩：
  //   · 非 Windows（macOS / Linux）：字体里没有点阵，一路矢量轮廓，12px 下又细又糊
  //   · 有效字号 > 16px（点阵最大只到 16px）：哪怕在 Windows 上也掉回矢量轮廓
  // 两种情况都换成无衬线（微软雅黑优先），由 <html> 上的 .font-sans 换掉 --font-ui。
  // 有效字号 = 12px × fit() 的整数倍缩放 × 设备像素比（浏览器缩放 / 系统缩放都算在 dpr 里）
  var UI_BASE_PX = 12, SIMSUN_BITMAP_MAX = 16;
  var IS_WINDOWS = /Windows/i.test(navigator.userAgent);
  var uiFontSans = null;                 // null = 还没判过
  function applyUiFont(scale) {
    var px = UI_BASE_PX * (scale || 1) * (window.devicePixelRatio || 1);
    var sans = !IS_WINDOWS || px > SIMSUN_BITMAP_MAX;
    if (sans === uiFontSans) return;
    uiFontSans = sans;
    document.documentElement.classList.toggle('font-sans', sans);
  }

  // 像素图（子菜单三角）只有在屏幕上正好落在**整数倍**时才保持锐利：倍数 = fit() 的 1x/2x/3x ×
  // devicePixelRatio（浏览器缩放与系统缩放都乘在 dpr 里）。1.1 / 1.25 / 1.75 这类非整数倍下，
  // 1 个逻辑像素会跨在半个设备像素上，crispEdges 只能就近吸附，台阶宽窄不匀反而更难看 ——
  // 这时换矢量版走抗锯齿（见 index.html 的 html.ui-aa）。
  // 浏览器缩放会改 dpr、同时改 CSS 视口 → 触发 resize → fit() 重算，不用额外监听。
  var uiAA = null;
  function applyPixelScale(scale) {
    var t = (scale || 1) * (window.devicePixelRatio || 1);
    var aa = Math.abs(t - Math.round(t)) > 0.02;   // 容差：dpr 给的是 1.100000023841858 这种浮点
    if (aa === uiAA) return;
    uiAA = aa;
    document.documentElement.classList.toggle('ui-aa', aa);
  }

  // ---------- 自适应缩放 ----------
  // 桌面上只用整数倍缩放：1x / 2x / 3x。小数缩放会把 1px 像素线拉成粗细不均的糊边，
  // 与「逐像素一致」直接冲突。
  // 屏幕连 1x 都装不下（手机）时走第二条路：按**物理像素**整分频 —— p = 1 个游戏像素占
  // 几个设备像素，p 仍然取整数，缩放比 s = p / devicePixelRatio。这样每个整数 CSS 坐标
  // 都正好落在整数个设备像素上；常见手机（dpr 3、视口 390）算出 p = 1，即
  // 1 个游戏像素 = 1 个物理像素，就是真 1:1 分辨率，整窗 774×644 物理像素完整可见。
  // 触摸主设备（手机 / 平板）还是鼠标档 —— 决定装不下时"缩到整窗可见"还是"保持 1x 靠滚动"
  var TOUCH_PRIMARY = false;
  try { TOUCH_PRIMARY = window.matchMedia('(pointer: coarse)').matches; } catch (err) {}

  function fit() {
    var app = appEl;
    // 外框尺寸实测：98.css 的 .window 带 3px padding，原来写死 22+24+2 会算错缩放
    var cssW = app.offsetWidth, cssH = app.offsetHeight;
    var availH = window.innerHeight - 24, availW = window.innerWidth - 24;
    var dpr = window.devicePixelRatio || 1;
    var k = Math.floor(Math.min(availW / cssW, availH / cssH));
    k = Math.max(1, Math.min(k, 3));
    var s = k, phys = false, pan = false;
    if (availW < cssW || availH < cssH) {
      // 装不下时的两种处理（2026-12-11 用户定：桌面高缩放档不要"自动缩小"）：
      //  · 触摸主设备（手机/平板）：仍按物理像素整分频缩到整窗可见，否则 774px 宽的窗在
      //    390 CSS 的屏上点都点不到；
      //  · 鼠标档（浏览器 Ctrl+ 放大、系统 125%~200%、或窗口拖得很窄）：**保持 1x 原尺寸**，
      //    不缩小 —— 整窗按 1:1 显示，装不下的部分靠滚动看（html.pan，见 index.html）
      if (TOUCH_PRIMARY) {
        var p = Math.max(1, Math.floor(Math.min(availW * dpr / cssW, availH * dpr / cssH)));
        s = p / dpr;
        phys = true;
        // 物理像素连 1:1 都装不下（如 360 CSS × DPR 2 = 720 物理像素，窗口要 774）：
        // 整数分频已到 1，再缩就没法整分了，只能退到小数等比缩放，先保证整窗可见
        if (cssW * s > availW || cssH * s > availH) s = Math.min(availW / cssW, availH / cssH);
      } else {
        s = 1; pan = true;
      }
    }
    SCALE = s;
    app.style.transform = 'scale(' + s + ')';
    // 居中余量为奇数时整窗落在 x.5 / y.5 上。这种情况**不能**用 translate 补那半个像素：
    // 合成器会把整层按小数偏移重采样，标题栏、菜单栏那些 1px 浮雕线被抹成两道
    // （2026-12-11 实测：窗宽 2141 时窗口左框一行 223 变成 96,239,224,96）。
    // 改成给 #wrap 补 1px padding，把可用空间撑成偶数，位置自己就落回整数像素。
    // pan（靠滚动看）时窗口贴左上角，不需要居中，也就不需要补。
    var wrapEl = document.getElementById('wrap');
    wrapEl.style.paddingLeft = wrapEl.style.paddingTop = '';
    document.documentElement.classList.toggle('pan', pan);
    if (dpr === 1 && !pan) {
      if ((Math.round(window.innerWidth) - app.offsetWidth) % 2) wrapEl.style.paddingLeft = '1px';
      if ((Math.round(window.innerHeight) - app.offsetHeight) % 2) wrapEl.style.paddingTop = '1px';
    } else if (pan) {
      // pan 下窗口从左上排；某一轴其实还装得下（只是另一轴超了）时，用 padding 把它居中，
      // 否则刚跨过"装不下"那条线的那一下，窗户会贴到边上 —— 用户看到的就是"突然蹦到左上角"
      var px0 = Math.floor((window.innerWidth - app.offsetWidth) / 2);
      var py0 = Math.floor((window.innerHeight - app.offsetHeight) / 2);
      if (px0 > 0) wrapEl.style.paddingLeft = px0 + 'px';
      if (py0 > 0) wrapEl.style.paddingTop = py0 + 'px';
    }
    // 只有"物理像素整分频"那档（手机，s = p/dpr）才用 translate 兜底把画布对回设备像素栅格。
    // 桌面档不再平移：s 是整数倍，位置本身就在整数 CSS 像素上；分数 dpr（1.25 / 1.5）下
    // 平移量必然是分数设备像素，只会把整层重采样糊掉，换不到真正的整齐。
    if (phys) {
      var cr = cv.getBoundingClientRect();
      var sx = Math.round(cr.left * dpr) / dpr - cr.left;
      var sy = Math.round(cr.top * dpr) / dpr - cr.top;
      if (sx || sy) app.style.transform = 'translate(' + sx + 'px,' + sy + 'px) scale(' + s + ')';
    }
    // pan 下窗口是从左上角排的（不这么排，flex 居中会把上沿/左沿裁到滚不到的地方）。
    // 但直接贴到 (0,0) 会看到"窗口突然蹦到左上角"（2026-12-11 用户报）—— 改成把**滚动位置**
    // 挪到溢出的正中，画面里窗户还是居中的，跟缩小前一模一样；想看边缘再自己滚。
    if (pan) {
      var de = document.documentElement;
      window.scrollTo(Math.round(Math.max(0, de.scrollWidth - window.innerWidth) / 2),
                       Math.round(Math.max(0, de.scrollHeight - window.innerHeight) / 2));
    } else if (window.scrollX || window.scrollY) {
      window.scrollTo(0, 0);
    }
    // 缩放倍数或视口变了，把拖到边上的窗口/对话框拉回可视区
    // （pan 档不拉：窗户本来就比视口大，滚动位置已经把它摆在正中，再按视口 clamp 会把它顶偏）
    if (!pan) clampInto(app, appOff, viewBounds(), 1);
    if (modal.classList.contains('on')) clampInto(dlg, dlgOff, viewBounds(), SCALE);
    // 说明档窗口按 1x 渲染（不跟着整数倍缩放）；只有手机那种物理像素档才一起缩，
    // 否则 1022px 宽的窗在手机上大半截在屏外
    // 说明窗比主窗宽。先缩小外框，让正文自身滚动，触屏仍保留主窗的像素倍率。
    HELP_SCALE = phys ? s : 1;
    if (helpEl) {
      helpEl.style.transform = HELP_SCALE === 1 ? '' : 'scale(' + HELP_SCALE + ')';
      helpEl.style.maxWidth = Math.floor(window.innerWidth / HELP_SCALE) + 'px';
      helpEl.style.maxHeight = Math.floor(window.innerHeight / HELP_SCALE) + 'px';
    }
    if (helpEl && !helpEl.hidden) clampInto(helpEl, helpOff, viewBounds(), 1);
    // 2x/3x 下字是按放大后的像素画的，点阵不覆盖 → 跟着换字体（浏览器缩放改 dpr 也会走到这里）
    applyUiFont(s);
    // 有效倍数 s × dpr 决定像素图（子菜单三角）走锐利版还是矢量版
    applyPixelScale(s);
  }
  window.addEventListener('resize', fit);

  // ---------- 启动 ----------
  var ico = document.getElementById('appIco');
  if (A.ico) ico.src = A.ico;
  buildMenu();
  var btnClose = document.querySelector('#app .title-bar-controls button[aria-label="Close"]');
  if (btnClose) btnClose.onclick = closeWindow;

  // 主窗标题栏：按住拖动 + 右键弹系统菜单。
  // 顺带补 Win98 的另一个入口：单左键点标题栏图标也会开系统菜单 —— 菜单挂标题栏下沿、
  // 与标题栏左对齐，滑出方向传 down（只往下滑，不往右下斜）
  var mainBar = appEl.querySelector('.title-bar');
  if (mainBar) {
    bindDrag(mainBar, appEl, appOff, viewBounds, function () { return 1; });
    mainBar.addEventListener('contextmenu', function (e) {
      e.preventDefault(); e.stopPropagation();
      openSysMenu('app', e.clientX, e.clientY, 'context');
    });
  }
  if (ico) ico.addEventListener('click', function (e) {
    e.stopPropagation();
    openSysMenuAtIcon('app');
  });

  fit();
  requestAnimationFrame(frame);

  // 调试/直连入口：#easy / #normal / #hard / #auto（自动演示，自测用）
  if (h === 'easy' || h === 'normal' || h === 'hard') {
    startGame(h);
  } else if (h === 'pause' || h === 'clear') {
    startGame('easy');
    var debugGame = G;
    setTimeout(function () {
      if (G !== debugGame || G.state !== 'playing' || pending || modal.classList.contains('on')) return;
      if (h === 'pause') togglePause(); else levelClear();
    }, 120);
  } else if (h === 'reflow') {
    // 自检入口：进第 7 关（左右集中）、溢出时间、消一对、弹一条事件消息
    startGame('easy');
    G.level = 6;
    G.grid = L.newBoard(G.cols, G.rows, 6);
    G.timeUsed = -18000;
    var p0 = L.firstPair(G.grid, G.cols, G.rows);
    if (p0) { clickCell(p0[0]); clickCell(p0[1]); }
    G.msg = { text: '~~安慰獎~~,送您時間 七秒!', t: performance.now() + 99999 };
  } else if (h === 'fx') {
    // 自检入口：消一对并停在「连线已画、两牌还没消失」的那一帧
    // （停留时长必须**先**拉长，消除时才注册的定时器才拿得到这个值）
    startGame('easy');
    CLEAR_HOLD = 60000;   // 60s：截图期间不会到期
    // 挑最远的一对，保证连线足够长、能看清线形与拐角
    var all = L.allPairs(G.grid, G.cols, G.rows), pf = null, far = -1;
    all.forEach(function (q) {
      var d = Math.abs(q[0] % G.cols - q[1] % G.cols) + Math.abs((q[0] / G.cols | 0) - (q[1] / G.cols | 0));
      if (d > far) { far = d; pf = q; }
    });
    if (pf) { clickCell(pf[0]); clickCell(pf[1]); }
  } else if (h === 'sel') {
    // 自检入口：选中一张牌（看底色块是否换成同色相饱和版）
    startGame('easy');
    var ps = L.firstPair(G.grid, G.cols, G.rows);
    if (ps) clickCell(ps[0]);
  } else if (h === 'hint') {
    // 自检入口：用一次提示（看两牌是否换成「主题色+2」的饱和色且无描边）
    startGame('easy');
    G.hints = 9;
    useHint();
  } else if (h === 'hintsel') {
    // 自检入口：先提示，再点中提示里的第一张 ——
    // 期望：那一张换成「主题色」饱和版，另一张仍是指示色；再点一次取消选中应回到指示色
    startGame('easy');
    G.hints = 9;
    useHint();
    if (G.hintPair) clickCell(G.hintPair[0]);
  } else if (h === 'auto') {
    startGame('easy');
    window.__autoLog = [];
    autoTimer = setInterval(function () {
      if (!G || scene !== 'playing' || G.state === 'over') { stopDemo(); return; }
      if (modal.classList.contains('on')) {
        if (G.state === 'clear' && modalDefault && modalDefault.isConnected) modalDefault.click();
        else stopDemo();
        return;
      }
      if (pending || G.state !== 'playing') return;
      var pair = L.firstPair(G.grid, G.cols, G.rows);
      if (!pair) return;
      G.selected = null;
      clickCell(pair[0]); clickCell(pair[1]);
      window.__autoLog.push([G.level, G.score, L.countLeft(G.grid)]);
    }, 40);
  }
})();
