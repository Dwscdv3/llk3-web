// 两个合成器共用原资源编号。曲名取自 MIDI 轨道和《连连看3完全版》
// 背景音乐全收录（BV1L4411Z7th），曲终人散按本地文件 110.mid 编号。
(function () {
  'use strict';
  const titles = {
    101:'花葬', 102:'Honey Bee', 103:'一个人的我依然会微笑', 104:'每天爱你多一些',
    105:'Making Love Out of Nothing at All', 106:"Nothing's Gonna Change My Love for You",
    107:'Without You', 108:'新不了情', 109:'泪海', 110:'曲终人散', 111:'用心良苦',
    112:'宽容', 113:'太想爱你', 114:'吻别', 115:'姐妹', 116:'听海', 117:'我愿意'
  };
  const ids = Object.keys(titles);
  // work/synthbuild/measure_music.mjs 整曲测量，按 101..117 排列。
  // 静音启动时也能查看时长并预选位置，无需先加载合成器。
  const lengths = [288,96.158,209.169,272.007,306.462,241.744,218.807,258.935,285.34,264.54,182.824,306.667,146.632,189.667,256.604,298.065,259.291];
  const loudness = {
    standard:[-27.6,-14.6,-25.9,-21.4,-22.2,-19.6,-19.5,-20.1,-33.9,-28.5,-29.4,-27,-29.5,-35.3,-25.5,-23.9,-26.9],
    aac:[-27.9,-14.8,-26,-21.7,-22.5,-19.7,-19.7,-20.3,-34,-28.7,-29.5,-27.3,-29.6,-35.4,-25.7,-24.1,-27.1],
    android8:[-27.5,-19.2,-26,-21.3,-22.4,-22.3,-21.2,-21.4,-34,-29.3,-29.5,-28.4,-29.8,-35.4,-25.6,-24.1,-26.9]
  };
  function gainAt(i) {
    const levels = loudness[window.ASSETS.musicProfile] || loudness.standard;
    return Math.pow(10,(-26-levels[i])/20);
  }
  function limiterCurve() {
    // 常规电平保持线性。仅将超过约 -3 dBFS 的意外尖峰平滑压到 0.89 以内。
    const curve = new Float32Array(2049);
    for (let i=0;i<curve.length;i++) {
      const x = i/1024-1, excess = Math.abs(x)-.707;
      curve[i] = excess <= 0 ? x : Math.sign(x)*(.707+excess/(1+excess/.45));
    }
    return curve;
  }
  function musicOutput(ctx) {
    const input = ctx.createGain(), limiter = ctx.createWaveShaper();
    limiter.curve = limiterCurve();
    input.connect(limiter);
    limiter.connect(ctx.destination);
    return {input, tune(i) { input.gain.value = gainAt(i); }};
  }
  const modes = {order:'顺序播放', shuffle:'随机播放', one:'单曲循环'};
  let mode, index, pending = [], playing = false;
  let ctx, driver, loading, fault, initialTime = 0;

  // 每轮随机播完全部曲目。换模式只改变下一首，不中断当前演奏。
  function resetQueue() {
    pending = ids.map((_,i) => i).filter(i => i !== index);
  }
  function setMode(value) {
    const newMode = Object.prototype.hasOwnProperty.call(modes,value) ? value : 'shuffle';
    if (mode === newMode) return;
    mode = newMode;
    if (index == null) index = mode === 'shuffle' ? Math.floor(Math.random()*ids.length) : 0;
    resetQueue();
  }
  function next() {
    if (mode === 'one') return index;
    if (mode === 'order') return (index + 1) % ids.length;
    const newRound = !pending.length;
    if (newRound) resetQueue();
    const pick = pending.splice(Math.floor(Math.random()*pending.length),1)[0];
    // 上轮末曲不能紧接着重播，但仍要在新一轮中出现一次。
    if (newRound) pending.push(index);
    return pick;
  }
  function duration() {
    return driver && !fault && driver.duration(index) || lengths[index];
  }
  function position() {
    return driver && !fault ? Math.max(0,Math.min(driver.position(),duration())) : initialTime;
  }
  function seek(seconds) {
    const length = duration();
    if (!length || fault || !Number.isFinite(seconds)) return;
    const time = Math.max(0,Math.min(seconds,length-.01));
    if (driver) driver.seek(time);
    else initialTime = time;
  }
  function select(i) {
    index = i;
    initialTime = 0;
    if (driver) driver.select(i);
    music.onchange();
  }
  function bytes(value) {
    if (value instanceof ArrayBuffer) return value;
    const bin = atob(value), a = new Uint8Array(bin.length);
    for (let i=0;i<a.length;i++) a[i] = bin.charCodeAt(i);
    return a.buffer;
  }
  function fail(e) {
    fault = e;
    pause();
    music.onchange();
    console.warn('无法播放音乐',e);
  }
  function init() {
    if (loading || fault) return loading;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      ctx.onstatechange = () => {
        if (!playing && ctx.state === 'running') pause();
      };
      loading = Promise.resolve(window.__BOOT_READY).then(() => {
        const a = window.ASSETS;
        const list = ids.map(id => ({binary:bytes(a.midi[id]),fileName:id + '.mid'}));
        return window.createMusicDriver(ctx,bytes(a.dls),list,() => select(next()),fail,musicOutput(ctx));
      }).then(d => {
        driver = d;
        driver.select(index,initialTime);
        if (playing) driver.resume();
        else pause();
      }).catch(fail);
    } catch (e) { fail(e); }
    return loading;
  }
  function play() {
    if (fault) return;
    const resuming = !playing;
    playing = true;
    init();
    if (!ctx || fault) return;
    if (resuming || ctx.state !== 'running') ctx.resume().catch(() => {});
    if (driver) driver.resume();
  }
  function pause() {
    playing = false;
    if (driver) driver.pause();
    // 冻结音乐自己的时钟，保留延音和已排队的音频，音效用独立的 Audio。
    if (ctx && ctx.state !== 'closed') ctx.suspend().catch(() => {});
  }

  const music = window.Music = {
    titles, modes, setMode, init, play, pause, duration, position, seek,
    choose(id) {
      const i = ids.indexOf(String(id));
      if (i < 0) return;
      select(i);
      resetQueue();
    },
    onchange() {},
    currentSong: () => ids[index],
    mode: () => mode,
    state: () => fault ? 'failed' : driver ? 'ready' : loading ? 'loading' : 'idle',
    error: () => fault,
    _debug: () => ({ctx,seq:driver && driver.seq,synth:driver && driver.synth,gainAt,limiterCurve})
  };
})();
