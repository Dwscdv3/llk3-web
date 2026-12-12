/* 背景音乐：用 Windows XP 内置 GM 波表（gm.dls）实时合成原版 MIDI。
 *
 * 合成器用 SpessaSynth（Apache-2.0），DLS Level 1/2 会先转成 SF2 再播，
 * 官方声明对 gm.dls 做过测试。所有资源（波表、17 首 MIDI、worklet）都由
 * build_web.py 内联成 base64，因此单文件、离线可播。
 *
 * 播放行为按反汇编还原（0x49cdc0 / 0x49ca40）：
 *   开局选一首 → mciSendString "play" 播一遍 →
 *   Timer_PlayMidi 轮询 "status ... mode"，发现 stopped 就 close 并随机换下一首。
 * 也就是「随机轮播、播完换曲」，没有 pause/resume 命令 —— 所以原版暂停菜单
 * 不会停音乐（这里照样处理，见 FEATURES.pauseMusic）。
 */
(function () {
  'use strict';

  var A = window.ASSETS || {};
  var CAB = window.AudioContext || window.webkitAudioContext;
  var M = {};

  // 与 ui.js 的 FEATURES 同一口径（build_web.py 注入 window.__EDITION）：
  //   faithful = 复刻原版「自然续播独立 Int(Rnd*8+101) 抽一首」
  //   enhanced = 开局洗牌一次，按随机顺序轮播一圈再循环
  var ENHANCED = (typeof window !== 'undefined' && window.__EDITION) === 'enhanced';

  var enabled = true;        // 对应菜单「音乐开关(M)」，原版默认勾选
  var restartPending = false;
  var wantPlay = false;      // 当前是否应该出声（在游戏里 / 已开始）
  var state = 'idle';        // idle | loading | ready | failed
  var error = null;
  var ctx = null, synth = null, seq = null;
  var initPromise = null;

  // 音量保持原样：不做任何增益补偿，合成器输出直接进 destination。
  // 这 17 首 MIDI 自己的 CC7/CC11 差别本来就大（离线实测峰值 102 = 0.95、
  // 105 = 0.41、101 = 0.19、110/117 = 0.08），原版系统合成器也是这么播的，
  // 加了增益反而会把 102 推到削波。

  function b64bytes(s) {
    var bin = atob(s), n = bin.length, u8 = new Uint8Array(n);
    for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }

  function warn(msg, e) {
    if (window.console && console.warn) console.warn('[Music] ' + msg, e || '');
  }

  /** 建 AudioContext、装 worklet、灌波表、建播放列表。幂等。
   *
   *  压缩版（build_web.py --gz）里合成器源码、worklet、波表、MIDI 都是 deflate-raw 压缩的，
   *  由 index.html 注入的加载器异步解开，解开前 window.__BOOT_READY 不 resolve；
   *  普通构建里它不存在，Promise.resolve(undefined) 立即通过，行为与以前一致。 */
  function init() {
    if (initPromise) return initPromise;
    state = 'loading';
    initPromise = Promise.resolve(window.__BOOT_READY).then(boot).catch(function (e) {
      state = 'failed';
      error = e;
      warn('初始化失败', e);
    });
    return initPromise;
  }

  function boot() {
      var S = window.SpessaSynth;
      if (!CAB) { state = 'failed'; error = new Error('浏览器不支持 Web Audio'); return Promise.resolve(); }
      if (!S) { state = 'failed'; error = new Error('合成器没加载'); return Promise.resolve(); }
      if (!A.dls) { state = 'failed'; error = new Error('缺少波表资源'); return Promise.resolve(); }

      ctx = new CAB();
      var procUrl = 'data:text/javascript;base64,' + window.__SPESSA_PROC;

      return ctx.audioWorklet.addModule(procUrl).then(function () {
        synth = new S.WorkletSynthesizer(ctx);
        synth.connect(ctx.destination);
        return synth.soundBankManager.addSoundBank(
          A.dls instanceof ArrayBuffer ? A.dls : b64bytes(A.dls), 'gm');
      }).then(function () {
        seq = new S.Sequencer(synth);
        seq.skipToFirstNoteOn = ENHANCED;   // 忠实版照原版从 0 秒放，不跳过前奏的静音
        if (ENHANCED) {
          // 增强版：开局洗牌一次，之后按这个随机顺序依次播、播完一圈再回到开头。
          // 注意 loopCount 在 4.x 里是「当前这首重复几遍」，不是「整张列表循环几遍」：
          // 设 Infinity 会让同一首无限重播（曾经踩过）。这里必须是 0，靠
          // autoNextSong 往后翻、翻到列表末尾会自动回到第 1 首，顺序保持不变。
          seq.loopCount = 0;
          seq.shuffleSongs = true;
          seq.autoNextSong = true;
        } else {
          // 忠实版：原版是每首播完 close MyMidi、重新 Int(Rnd*8+101) 独立抽一首
          //（0x49ca40），所以可能连着两首抽到同一首。这里关掉列表轮播与自动下一首，
          // 由 songEnded 事件自己重新抽签。
          seq.loopCount = 0;
          seq.shuffleSongs = false;
          seq.autoNextSong = false;
          seq.eventHandler.addEvent('songEnded', 'llk-next-song', onSongEnded);
        }
        var keys = Object.keys(A.midi || {}).sort();
        var list = [];
        for (var i = 0; i < keys.length; i++) {
          list.push({ binary: b64bytes(A.midi[keys[i]]), fileName: keys[i] + '.mid' });
        }
        seq.loadNewSongList(list);
        if (!ENHANCED) {
          // 原版 Form_Load 就先随机抽一首再 play
          var first = window.LLK.random.firstSong;
          if (first >= 0) { try { seq.songIndex = first; } catch (e) {} }
        }
        state = 'ready';
        if (wantPlay && enabled) play();
        else silence();
      });
  }

  function play() {
    wantPlay = true;
    if (state === 'failed') return;
    if (state !== 'ready') { init(); return; }
    if (!enabled) return;
    if (ctx.state === 'suspended') ctx.resume();
    if (restartPending) { restartPending = false; restartRandom(); return; }
    if (!seq.paused) return;      // 已经在播，别重头再来
    try { seq.play(); } catch (e) { warn('play 失败', e); }
  }

  function pauseOnly() {
    if (state !== 'ready') return;
    try { seq.pause(); } catch (e) {}
  }

  function silence() {
    if (state !== 'ready') return;
    try { seq.pause(); synth.stopAll(true); } catch (e) {}
  }

  /** 随机挑一首的索引。n<2 时返回 0；给了 exclude 就避开它（开关「换下一首」用）。 */
  function randomIndex(exclude, limit) {
    var n = (seq && seq.songCount) || 0;
    if (limit) n = Math.min(n, limit);
    if (!n) return -1;
    if (n === 1) return 0;
    var idx = window.LLK.random.index(n), guard = 0;
    if (exclude != null) {
      while (idx === exclude && guard++ < 32) idx = window.LLK.random.index(n);
      if (idx === exclude) idx = (idx + 1) % n;
    }
    return idx;
  }

  /** 把播放位置归零。换曲瞬间设置常被内部流程吞掉，所以连设三次兜底。 */
  function seekStart() {
    if (!seq) return;
    var z = function () { try { seq.currentTime = 0; } catch (e) {} };
    z();
    setTimeout(z, 120);
    setTimeout(z, 400);
  }

  /** 忠实版曲末回调：原版 Timer_PlayMidi 发现 stopped 就 close 再独立抽一首
   *  （0x49ca40），抽签不排除当前曲 —— 所以这里允许连续两首相同。 */
  function onSongEnded() {
    if (!wantPlay || !enabled || state !== 'ready') return;
    var idx = randomIndex(null, 8);    // 0x49cc6e，101..108，可重复
    if (idx >= 0) { try { seq.songIndex = idx; } catch (e) { warn('换曲失败', e); } }
    try { seq.play(); } catch (e) { warn('play 失败', e); }
    seekStart();
  }

  /** 开关重新打开时换一首与当前不同的从头播（用户口径，两个版本一致）。 */
  function restartRandom() {
    if (!seq) return;
    var cur = seq.songIndex;
    var idx = randomIndex(cur);
    if (idx >= 0 && idx !== cur) {
      try { seq.songIndex = idx; } catch (e) { warn('换曲失败', e); }
    }
    try { seq.play(); } catch (e) { warn('play 失败', e); }
    seekStart();
  }

  M.play = play;

  /** 暂停（保留播放位置）。原版没有这步 —— 它的暂停菜单不动音乐，
   *  这里只给增强版当开关用。 */
  M.pause = function () { wantPlay = false; pauseOnly(); };
  M.resume = play;

  /** 离开游戏 / 关闭音乐：停声并清空当前发声的音符。 */
  M.stop = function () {
    wantPlay = false;
    silence();
  };

  /** 音乐开关：关闭 = 立刻静音；重新打开 = 换一首随机的从头播，
   *  而不是接着刚才停下的位置继续（用户口径）。 */
  M.setEnabled = function (v) {
    enabled = !!v;
    restartPending = enabled;
    if (!enabled) silence();
    else if (wantPlay) play();
  };

  M.isEnabled = function () { return enabled; };
  M.isReady = function () { return state === 'ready'; };
  M.state = function () { return state; };
  M.error = function () { return error; };
  M.init = init;

  /** 当前曲目编号（如 '112'），调试用。 */
  M.currentSong = function () {
    try {
      if (!seq || !seq.midiData || !seq.midiData.fileName) return '';
      return String(seq.midiData.fileName).replace(/\.mid$/i, '');
    } catch (e) { return ''; }
  };

  /** 内部节点，仅用于本地联调（接 AnalyserNode 量电平）。 */
  M._debug = function () { return { ctx: ctx, synth: synth, seq: seq }; };

  window.Music = M;
})();
