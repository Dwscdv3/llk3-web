// 默认增强版。音频时钟由 player.js 暂停，浮窗和关卡切换不干预乐曲。
window.createMusicDriver = async function (ctx, bank, list, ended, fail, output) {
  const S = window.SpessaSynth;
  await ctx.audioWorklet.addModule('data:text/javascript;base64,' + window.__SPESSA_PROC);
  const synth = new S.WorkletSynthesizer(ctx);
  synth.connect(output.input);
  await synth.soundBankManager.addSoundBank(bank,'gm');
  const seq = new S.Sequencer(synth);
  seq.skipToFirstNoteOn = true;
  seq.loopCount = 0;
  seq.autoNextSong = false;
  seq.eventHandler.addEvent('midiError','load',fail);
  seq.eventHandler.addEvent('songEnded','advance',() => {
    if (target == null) ended();
  });

  // worklet 异步回报索引。连点时只在上次切歌确认后发出最后的请求，
  // 避免 A → B → A 时序列器仍以为当前是 A，吞掉第二次切换。
  let target, position;
  // 音频时钟冻结时，跳转回执可能要等恢复播放才到达。
  seq.eventHandler.addEvent('timeChange','seek',() => {
    // 跳过开头的静音时，回报的时间可以不同于请求值。
    if (target == null) position = null;
  });
  function switchSong() {
    if (target == null || seq.isLoading) return;
    if (seq.songIndex !== target) {
      seq.songIndex = target;
      return;
    }
    output.tune(target);
    target = null;
    seq.currentTime = position;
    seq.play();
  }
  seq.eventHandler.addEvent('songChange','select',switchSong);
  seq.loadNewSongList(list);
  return {
    seq, synth,
    select(i, seconds = 0) { target = i; position = seconds; switchSong(); },
    seek(seconds) {
      position = seconds;
      if (target == null) seq.currentTime = seconds;
    },
    position: () => position == null ? seq.currentTime : position,
    duration: i => seq.songListData[i] ? seq.songListData[i].duration : 0,
    resume() {},
    pause() {}
  };
};
