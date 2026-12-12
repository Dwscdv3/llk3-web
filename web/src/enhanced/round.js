/* 增强版单人回合。时间由调用方单调时钟提供，不依赖帧率、动画或弹窗回调。 */
(function (root) {
  'use strict';
  const L = root.LLK, B = root.TouchBoard;
  const modes = {timed: '计时挑战', casual: '休闲模式'};
  const names = {easy: '简单', normal: '普通', hard: '困难'};
  // 一关内连续 15 对未中则第 16 对必出。按有限局长反求基础概率，
  // 含保底的整关期望依次是 4、6、8 次。递推校验见 work/test_touch.js。
  const limit = 16;
  const odds = {easy: 0.070340313286881, normal: 0.084441983269465, hard: 0.088511470804945};
  // 按 LLK.EVENTS 前八档的原文排列，提示 +2 保留原来的称赞语。
  const prizeNames = ['超级大奖','头奖','二奖','三奖','普奖','不错喔','普奖','安慰奖'];

  // 先判定是否触发，再在 100 点权重内分配。扣减让出的份额按原比例还给同类奖励。
  function eventWeights(g, pity) {
    const weights = L.EVENTS.map(event => event.p);
    const start = L.DIFF[g.key];
    function distribute(indices, amount) {
      const total = indices.reduce((sum,i) => sum + L.EVENTS[i].p,0);
      for (const i of indices) weights[i] += amount * L.EVENTS[i].p / total;
    }
    function adjust(loss, gains, fraction) {
      const base = weights[loss];
      weights[loss] = pity ? 0 : base * Math.max(0,Math.min(1,fraction));
      distribute(gains,base - weights[loss]);
    }
    if (g.mode === 'timed') {
      const left = L.timeLeftSec(g.timeMax,g.timeUsed);
      adjust(8,[7],(left - 7)/(g.timeMax - 7));
    } else {
      // 休闲无时间事件，空出的 24 点仅分给正奖励，保留倒扣上限。
      distribute([0,1,2,3,4,5,6],weights[7]+weights[8]);
      weights[7] = weights[8] = 0;
    }
    adjust(9,[1,5,6],g.hints/start.hints);
    adjust(10,[0,2],g.lives/start.lives);
    return weights;
  }

  function reward(g, random) {
    if (++g.dry < limit && random() >= odds[g.key]) return null;
    const pity = g.dry === limit;
    g.dry = 0;
    const weights = eventWeights(g,pity);
    let r = random() * 100, index = 0;
    for (let i=0;i<weights.length;i++) {
      if (!weights[i]) continue;
      index = i;
      if ((r -= weights[i]) < 0) break;
    }
    const e = L.EVENTS[index].effect;
    g.lives += e.lives || 0;
    g.hints += e.hints || 0;
    g.score += e.score || 0;
    if (e.time) g.timeUsed -= e.time * 1000;
    const value = e.lives || e.hints || e.score || e.time;
    const penalty = value < 0;
    const resource = e.lives ? '洗牌' : e.hints ? '提示' : e.score ? '得分' : '时间';
    const label = (penalty ? '倒扣' : prizeNames[index]) + ' · ' + resource +
      (penalty ? ' −' : ' +') + Math.abs(value) + (e.time ? ' 秒' : '');
    const sound = penalty ? 'ev_bad' : e.lives === 2 || e.hints === 3 ? 'ev_big' :
      e.lives || e.hints === 2 || e.score === 2500 ? 'ev_ok' : 'ev_mid';
    return {label, sound, pity, penalty};
  }

  function deal(g) {
    g.grid = B.shuffled(L.dealSeq(g.cols * g.rows), g.cols, g.rows, Math.random);
    g.tint = L.pickTint(g.tint);
    g.last = null;
    g.dry = g.timeUsed = g.bonus = 0;
    g.selected = -1;
    g.hint = null;
    g.phase = 'ready';
    return g;
  }

  function create(mode, key) {
    const d = L.DIFF[key];
    return deal({mode, key, level: 0, cols: d.cols, rows: d.rows, timeMax: d.time,
      lives: d.lives, hints: d.hints, score: 0});
  }

  function next(g) {
    if (g.phase !== 'clear') return;
    g.level++;
    g.lives++;
    g.hints++;
    deal(g);
  }

  function tick(g, now) {
    if (g.phase !== 'playing') return;
    if (g.mode === 'timed') {
      g.timeUsed += Math.max(0, now - g.last);
      if (g.timeUsed >= g.timeMax * 1000) {
        g.timeUsed = g.timeMax * 1000;
        g.phase = 'timeout';
        g.bonus = g.lives * 50;
        g.score += g.bonus;
      }
    }
    g.last = now;
  }

  function active(g) { return g.phase === 'playing' || g.phase === 'ready'; }
  function begin(g, now) {
    if (g.phase === 'ready') { g.phase = 'playing'; g.last = now; }
  }
  function pause(g, now) {
    tick(g, now);
    if (g.phase === 'playing') g.phase = 'paused';
  }
  function resume(g, now) {
    if (g.phase === 'paused') { g.phase = 'playing'; g.last = now; }
  }

  function hint(g, now) {
    tick(g, now);
    if (!active(g) || !g.hints) return false;
    const p = L.hintPair(g.grid, g.cols, g.rows, g.hint);
    if (!p || (g.hint && p[0] === g.hint[0] && p[1] === g.hint[1])) return false;
    begin(g, now);
    g.selected = -1;
    g.hint = p;
    g.hints--;
    return true;
  }

  function shuffle(g, now, automatic) {
    tick(g, now);
    if (!active(g)) return false;
    const free = automatic && g.mode === 'casual';
    if (!free && !g.lives) {
      if (automatic) g.phase = 'stuck';
      return false;
    }
    const grid = B.shuffled(g.grid, g.cols, g.rows, Math.random);
    if (!automatic && !grid.some((v, i) => L.kindOf(v) !== L.kindOf(g.grid[i]))) return false;
    begin(g, now);
    if (!free) g.lives--;
    g.grid = grid;
    g.selected = -1;
    g.hint = null;
    return true;
  }

  function pick(g, i, now, random = Math.random) {
    tick(g, now);
    if (!active(g)) return null;
    const a = g.selected;
    if (!g.grid[i] || i === a) {
      g.selected = -1;
      return a < 0 ? null : {sound: 'cancel'};
    }
    begin(g, now);
    g.selected = i;
    if (a < 0 || L.kindOf(g.grid[a]) !== L.kindOf(g.grid[i])) return {sound: 'select'};
    const path = L.connect(g.grid, g.cols, g.rows, a, i);
    if (!path) return {sound: 'error', blocked: [a, i]};
    // 一次输入提交全部状态，视觉反馈无权再改牌局。最后一对按点击时刻算。
    g.selected = -1;
    g.score += L.pairScore(g.level);
    // 动态权重和常规回时都取本对消除瞬间的剩余时间。
    const gain = g.mode === 'timed' ? L.timeGain(g.timeMax,g.timeUsed) : 0;
    const result = {sound: 'match', path, pair: [a, i], prize: reward(g, random)};
    g.timeUsed -= gain;
    g.grid[a] = g.grid[i] = 0;
    const flow = L.reflow(g.level, g.grid, g.cols, g.rows);
    g.grid = flow.grid;
    if (g.hint) {
      if (g.hint.includes(a) || g.hint.includes(i)) g.hint = null;
      else {
        g.hint = g.hint.map(B.destinations(g.cols, flow.moves)).sort((x,y) => x - y);
        if (!L.connect(g.grid, g.cols, g.rows, g.hint[0], g.hint[1])) {
          // 重排阻断了尚未使用的提示，免费换成可连的一组。
          g.hint = L.firstPair(g.grid, g.cols, g.rows);
          if (!g.hint) g.hints++;
        }
      }
    }
    if (!L.countLeft(g.grid)) {
      const sec = g.mode === 'timed' ? Math.ceil(g.timeMax - g.timeUsed / 1000) : 0;
      g.bonus = L.clearBonus(g.level, sec, g.lives, g.hints);
      g.score += g.bonus;
      g.phase = g.level === 10 ? 'won' : 'clear';
    } else if (!L.firstPair(g.grid, g.cols, g.rows)) {
      result.reshuffled = shuffle(g, now, true);
    }
    return result;
  }

  // 过关弹窗期间也保留下一关，避免被系统回收后丢掉整局。
  function snapshot(g) {
    if (g.phase === 'clear') {
      g = Object.assign({},g);
      next(g);
    }
    if (!['playing','paused'].includes(g.phase) && !(g.phase === 'ready' && g.level > 0)) return null;
    return {mode:g.mode, key:g.key, level:g.level, score:g.score, timeUsed:g.timeUsed, hints:g.hints,
      lives:g.lives, dry:g.dry, tint:g.tint, grid:Array.from(g.grid), hint:g.hint, ready:g.phase === 'ready'};
  }

  // 仅恢复有效的、进行中的棋盘。存档不直接作为运行时对象使用。
  function restore(s) {
    if (!s || !Object.keys(names).includes(s.key) || !Object.keys(modes).includes(s.mode)) return null;
    const d = L.DIFF[s.key];
    if (![s.level,s.score,s.hints,s.lives,s.dry].every(n => Number.isSafeInteger(n) && n >= 0) ||
        s.level > 10 || s.dry >= limit || !Number.isFinite(s.timeUsed) || s.timeUsed >= d.time * 1000 ||
        !Array.isArray(s.grid) || s.grid.length !== d.cols * d.rows ||
        !s.grid.every(n => Number.isInteger(n) && n >= 0 && n <= L.TYPES)) return null;
    const counts = [];
    s.grid.forEach(n => { if (n) counts[L.kindOf(n)] = (counts[L.kindOf(n)] || 0) + 1; });
    if (counts.some(n => n % 2 || n > 4) || !L.firstPair(s.grid, d.cols, d.rows)) return null;
    const g = {mode:s.mode, key:s.key, level:s.level, score:s.score, cols:d.cols, rows:d.rows,
      tint:Number.isInteger(s.tint) && s.tint >= 0 && s.tint < L.TINT_COUNT ? s.tint : L.pickTint(),
      timeMax:d.time, timeUsed:s.timeUsed, hints:s.hints, lives:s.lives, dry:s.dry,
      grid:Int8Array.from(s.grid), selected:-1, phase:s.ready ? 'ready' : 'paused', bonus:0, hint:null};
    if (Array.isArray(s.hint) && s.hint.length === 2 &&
        s.hint.every(i => Number.isInteger(i) && g.grid[i]) &&
        L.connect(g.grid, g.cols, g.rows, s.hint[0], s.hint[1])) g.hint = s.hint;
    return g;
  }

  root.TouchRound = {modes, names, odds, limit, eventWeights, reward, create, next, active, tick,
    pause, resume, hint, shuffle, pick, snapshot, restore};
})(window);
