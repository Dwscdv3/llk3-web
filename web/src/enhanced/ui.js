(function () {
  'use strict';
  const R = window.TouchRound, V = window.TouchView, music = window.Music;
  const $ = s => document.querySelector(s);
  const board = $('#board'), shade = $('#shade'), content = $('#content');
  const playlist = $('#playlist'), listButton = $('#listButton');
  const slider = $('#seek');
  let previewSong, progressTimer;
  const keys = Object.keys(R.names), modes = Object.keys(R.modes);
  const now = () => performance.now();
  const storeKey = 'llk3web.touch.v1';
  let readOnly = false, local = true;
  let data = {mode:'timed', key:'easy', music:true, sound:true, name:'', rows:[], round:null};
  let g, modal = null, held = null, pointer = null, savedFocus, lastSave = 0;
  let away = document.hidden, backgroundMusic = false, listPaused = false;
  const sounds = {};

  try {
    const raw = localStorage.getItem(storeKey);
    if (raw !== null) {
      const saved = JSON.parse(raw);
      if (!saved || !modes.includes(saved.mode) || !keys.includes(saved.key) ||
          typeof saved.name !== 'string' || !Array.isArray(saved.rows) ||
          !saved.rows.every(r => r && typeof r.name === 'string' && modes.includes(r.mode) &&
            keys.includes(r.key) && Number.isSafeInteger(r.score) && Number.isInteger(r.level))) throw Error();
      if (saved.round && !R.restore(saved.round)) throw Error();
      data = saved;
    }
  } catch (e) { readOnly = true; }

  function save() {
    if (g) data.round = R.snapshot(g);
    persist();
    lastSave = now();
  }
  // 单独保存播放偏好，过关浮窗内切换音乐不重新生成下一关。
  function persist() {
    if (readOnly) return;
    try { localStorage.setItem(storeKey, JSON.stringify(data)); local = true; }
    catch (e) { local = false; }
  }
  function warnIfUnsaved() {
    if (readOnly || !local) paragraph('无法保存，记录仅本次有效。');
  }
  function sound(key) {
    if (!key || !data.sound || document.hidden) return;
    try {
      const a = sounds[key] || (sounds[key] = new Audio(window.ASSETS.sfx[key]));
      a.volume = key === 'select' ? .68 : .55;
      a.currentTime = 0;
      const result = a.play();
      if (result) result.catch(() => {});
    } catch (e) { /* 静音不阻断对局 */ }
  }
  function audio() {
    if (data.music && (backgroundMusic || (!away && !document.hidden))) music.play();
    else music.pause();
  }
  function fitSong() {
    const song = $('#song'), box = $('#songBox');
    song.classList.remove('long');
    box.scrollLeft = 0;
    const shift = box.clientWidth - song.offsetWidth;
    if (shift < 0) {
      song.style.setProperty('--shift',shift + 'px');
      song.classList.add('long');
    }
  }
  function songTime(seconds) {
    const t = Math.floor(seconds);
    return Math.floor(t/60) + ':' + ('0' + t%60).slice(-2);
  }
  function updateProgress() {
    if (playlist.hidden || $('#timeline').hidden) return;
    const length = music.duration();
    slider.disabled = !length || !!music.error();
    if (!previewSong) {
      slider.max = length ? length.toFixed(1) : '1';
      slider.value = music.position();
    }
    const elapsed = songTime(+slider.value);
    const total = length ? songTime(Math.round(length)) : '--:--';
    $('#elapsed').textContent = elapsed;
    $('#duration').textContent = total;
    slider.setAttribute('aria-valuetext',elapsed + ' / ' + total);
    slider.style.setProperty('--played',100 * slider.value / slider.max + '%');
  }
  function resetPreview() {
    previewSong = null;
    updateProgress();
  }
  function initProgress() {
    // 只在播放后端支持定位时显示。
    $('#timeline').hidden = !music.seek || !music.duration || !music.position;
    slider.oninput = () => {
      if (!previewSong) previewSong = music.currentSong();
      updateProgress();
    };
    // 拖动时只预览时间，松手一次定位，避免反复清空分段缓冲。
    slider.onchange = () => {
      if (!previewSong || previewSong === music.currentSong()) music.seek(+slider.value);
      resetPreview();
    };
    slider.onblur = slider.onpointercancel = slider.ontouchcancel = resetPreview;
    const finish = () => setTimeout(() => { if (previewSong) resetPreview(); },0);
    slider.addEventListener('pointerup',finish);
    slider.addEventListener('touchend',finish);
    slider.addEventListener('mouseup',finish);
  }
  function updatePlayer() {
    const id = music.currentSong(), title = music.titles[id];
    const label = music.error() ? '音乐不可用' : title;
    if ($('#song').textContent !== label) {
      $('#song').textContent = label;
      $('#song').title = label;
      fitSong();
    }
    $('#mute').setAttribute('aria-pressed',String(!data.music));
    $('#mute').title = data.music ? '音乐静音' : '取消静音';
    if ($('#musicSwitch')) $('#musicSwitch').setAttribute('aria-checked',String(data.music));
    $('#background').setAttribute('aria-pressed',String(backgroundMusic));
    $('#background').title = backgroundMusic ? '关闭后台播放' : '启用后台播放';
    $('#tracks').querySelectorAll('button').forEach(b => {
      b.setAttribute('aria-pressed',String(b.dataset.song === id));
    });
    updateProgress();
  }
  function toggleMusic() {
    data.music = !data.music;
    audio();
    updatePlayer();
    persist();
  }
  // 列表可叠在暂停菜单和子页上。只在最底层弹窗也关闭后恢复棋盘。
  function syncOverlay() {
    const screen = $('#screen'), listing = !playlist.hidden;
    if (listing || modal) screen.setAttribute('aria-hidden','true');
    else screen.removeAttribute('aria-hidden');
    const paused = modal && g && (g.phase === 'paused' || g.phase === 'ready');
    screen.classList.toggle('obscured',listing || !!paused);
  }
  function closeList() {
    releaseButton();
    clearInterval(progressTimer);
    previewSong = null;
    playlist.hidden = true;
    listButton.setAttribute('aria-expanded','false');
    listButton.setAttribute('aria-pressed','false');
    shade.removeAttribute('aria-hidden');
    listButton.focus();
    if (listPaused) {
      listPaused = false;
      if (away || document.hidden) menuScreen();
      else R.resume(g,now());
    }
    syncOverlay();
  }
  function openList() {
    cancelPointer();
    settle();
    if (!modal && g && g.phase === 'playing') {
      R.pause(g,now());
      save();
      if (g.phase === 'timeout') result();
      else listPaused = true;
    }
    playlist.hidden = false;
    updateProgress();
    if (!$('#timeline').hidden) progressTimer = setInterval(updateProgress,200);
    listButton.setAttribute('aria-expanded','true');
    listButton.setAttribute('aria-pressed','true');
    const current = $('#tracks [aria-pressed=true]');
    current.focus();
    const tracks = $('#tracks');
    tracks.scrollTop += current.getBoundingClientRect().top - tracks.getBoundingClientRect().top -
      (tracks.clientHeight-current.offsetHeight)/2;
    syncOverlay();
    shade.setAttribute('aria-hidden','true');
  }
  function initPlayer() {
    music.setMode(data.order);
    initProgress();
    music.onchange = updatePlayer;
    options(music.modes,music.mode(),value => {
      music.setMode(value);
      data.order = value;
      persist();
    },$('#playModes'));
    Object.keys(music.titles).forEach((id,i) => {
      const b = document.createElement('button');
      b.dataset.song = id;
      b.dataset.number = ('0' + (i+1)).slice(-2);
      b.textContent = music.titles[id];
      b.onclick = () => { music.choose(id); closeList(); };
      $('#tracks').appendChild(b);
    });
    listButton.onclick = () => playlist.hidden ? openList() : closeList();
    $('#closeList').onclick = closeList;
    playlist.onclick = e => { if (e.target === playlist) closeList(); };
    $('#mute').onclick = toggleMusic;
    $('#background').onclick = () => {
      backgroundMusic = !backgroundMusic;
      updatePlayer();
      audio();
    };
    updatePlayer();
    audio();
    // 浏览器拦截自动播放或系统中断后，在用户手势里再次唤醒音频。
    const unlock = () => { if (data.music && !document.hidden && !away) music.play(); };
    document.addEventListener('click',unlock,true);
    document.addEventListener('keydown',unlock,true);
    document.addEventListener('touchend',unlock,true);
  }

  // 静态按钮和动态弹窗共用按压反馈。只变外观，激活仍由原生 click 负责。
  let press = null;
  function releaseButton() {
    if (press) press.button.classList.remove('is-down');
    press = null;
  }
  function pressButton(target,id) {
    const button = target.closest('button:enabled:not([data-index])');
    if (!button) return;
    releaseButton();
    press = {button,id};
    button.classList.add('is-down');
  }
  function trackButton(id,x,y) {
    if (!press || press.id !== id) return;
    const el = document.elementFromPoint(x,y);
    press.button.classList.toggle('is-down',!!el && press.button.contains(el));
  }
  function endButton(id) {
    if (press && press.id === id) releaseButton();
  }
  const pointerEvents = !!window.PointerEvent;
  document.addEventListener(pointerEvents ? 'pointerdown' : 'mousedown', e => {
    if (e.button === 0 && e.isPrimary !== false) pressButton(e.target,e.pointerId);
  },true);
  document.addEventListener(pointerEvents ? 'pointermove' : 'mousemove', e => trackButton(e.pointerId,e.clientX,e.clientY),true);
  window.addEventListener(pointerEvents ? 'pointerup' : 'mouseup',e=>endButton(e.pointerId),true);
  if (pointerEvents) {
    window.addEventListener('pointercancel',e=>endButton(e.pointerId),true);
  } else {
    document.addEventListener('touchstart',e=>pressButton(e.target,e.changedTouches[0].identifier),{passive:true});
    document.addEventListener('touchmove',e=>{
      const t=e.changedTouches[0];
      trackButton(t.identifier,t.clientX,t.clientY);
    },{passive:true});
    document.addEventListener('touchend',releaseButton);
    document.addEventListener('touchcancel',releaseButton);
  }
  document.addEventListener('keydown',e=>{
    if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) pressButton(e.target,e.key);
  },true);
  document.addEventListener('keyup',e=>endButton(e.key),true);
  document.addEventListener('focusout',e=>{
    if (press && press.button === e.target) releaseButton();
  });
  window.addEventListener('blur',releaseButton);

  function paragraph(text, cls) {
    const node = document.createElement('p');
    node.textContent = text;
    node.className = cls || '';
    content.appendChild(node);
    return node;
  }
  function action(label, fn, cls) {
    const button = document.createElement('button');
    button.textContent = label;
    button.className = 'action ' + (cls || '');
    button.onclick = fn;
    content.appendChild(button);
    return button;
  }
  function options(items, value, change, target) {
    const row = target || document.createElement('div');
    row.className = 'options';
    Object.keys(items).forEach(k => {
      const b = document.createElement('button');
      b.textContent = items[k];
      b.setAttribute('aria-pressed',String(k === value));
      b.onclick = () => {
        Array.from(row.children).forEach(c => c.setAttribute('aria-pressed', String(c === b)));
        change(k);
      };
      row.appendChild(b);
    });
    if (!target) content.appendChild(row);
  }

  function show(title, back) {
    releaseButton();
    if (!modal) savedFocus = document.activeElement;
    cancelPointer();
    modal = {back};
    V.notice('');
    $('#heading').textContent = title;
    $('#dismiss').hidden = !back;
    $('#dismiss').onclick = back || null;
    content.textContent = '';
    content.className = '';
    shade.hidden = false;
    $('#dialog').scrollTop = 0;
    $('#dialog').focus();
    syncOverlay();
  }
  function hide() {
    releaseButton();
    modal = null;
    syncOverlay();
    shade.hidden = true;
    if (g) V.draw(g);
    if (savedFocus && document.contains(savedFocus)) savedFocus.focus();
  }
  function resume() {
    if (document.hidden) return;
    R.resume(g,now());
    hide();
  }
  function menuScreen() {
    show(g.phase === 'paused' ? '已暂停' : '游戏菜单', resume);
    content.className = 'menu';
    action(g.phase === 'ready' ? '回到棋盘' : '继续游戏',resume,'primary');
    action('重新开局', () => choose(menuScreen));
    action('排行榜', () => scores(menuScreen));
    action('玩法说明', () => help(menuScreen));
    action('设置', () => settings(menuScreen));
    action('返回标题', home);
    if (g.phase === 'paused' || g.level) action('放弃本局', () => {
      show('放弃本局？', menuScreen);
      paragraph('进度将清除，本局不计分。');
      action('继续游戏',resume,'primary');
      action('确认放弃', () => { g = null; data.round = null; save(); home(); },'danger');
    },'danger');
  }
  function settings(back) {
    show('设置',back);
    function toggle(key, label) {
      const b = action(label, () => {
        if (key === 'music') { toggleMusic(); return; }
        data[key] = !data[key];
        b.setAttribute('aria-checked', String(data[key]));
        if (data.sound) sound('select');
        else Object.keys(sounds).forEach(k => sounds[k].pause());
        save();
      });
      b.className = 'switch';
      if (key === 'music') b.id = 'musicSwitch';
      b.setAttribute('role','switch');
      b.setAttribute('aria-checked',String(data[key]));
      b.appendChild(document.createElement('i'));
    }
    toggle('music','背景音乐');
    toggle('sound','游戏音效');
    if (music.state() === 'failed') paragraph('背景音乐不可用。');
    warnIfUnsaved();
    action('完成',back,'primary');
  }
  function help(back) {
    show('玩法说明', back);
    paragraph('点选或拖动连接两张相同的牌，清空棋盘即可过关。');
    paragraph('连线只能横竖走，最多拐两次，可以绕到棋盘外。');
    paragraph('计时模式消牌加时，死局扣一次洗牌。休闲模式不限时，死局免费重排。');
    action('知道了',back,'primary');
  }

  function selectMode(mode) {
    data.mode = mode;
    document.querySelectorAll('[data-mode]').forEach(b => {
      b.setAttribute('aria-pressed',String(b.dataset.mode === mode));
    });
  }
  function home() {
    g = null;
    $('#game').hidden = true;
    $('#home').hidden = false;
    selectMode(data.mode);
    const s = data.round;
    $('#continue').hidden = !s;
    if (s) $('#continue').textContent = '继续游戏 · ' + R.names[s.key] + ' 第 ' + (s.level+1) + ' 关';
    hide();
  }
  function enter() {
    $('#home').hidden = true;
    $('#game').hidden = false;
    V.layout(g);
    hide();
  }
  function newFromTitle(key) {
    if (!data.round) { start(data.mode,key); return; }
    show('开始新游戏？',hide);
    paragraph('将替换上次进度。');
    action('开始' + R.names[key] + '难度',() => start(data.mode,key),'primary');
    action('返回',hide);
  }
  function start(mode,key) {
    data.mode = mode;
    data.key = key;
    g = R.create(mode,key);
    save();
    enter();
  }
  function choose(back) {
    const reset = g.phase === 'paused' || (g.phase === 'ready' && g.level > 0);
    show(reset ? '重新开局' : '选择玩法',back);
    let mode = g.mode, key = g.key;
    options(R.modes,mode,v => { mode = v; });
    options(R.names,key,v => { key = v; });
    if (reset) paragraph('重开将清除本局进度。');
    action(reset ? '确认重新开局' : '开始游戏', () => start(mode,key), 'primary');
    if (reset) action('继续本局',resume);
  }

  function scores(back) {
    show('排行榜',back);
    let mode = g ? g.mode : data.mode, key = g ? g.key : data.key;
    options(R.modes,mode,v => { mode = v; refresh(); });
    options(Object.assign({all:'全部'}, R.names),key,v => { key = v; refresh(); });
    const table = document.createElement('table');
    content.appendChild(table);
    function refresh() {
      table.textContent = '';
      const rows = data.rows.filter(r => r.mode === mode && (key === 'all' || r.key === key));
      if (!rows.length) table.insertRow().insertCell().textContent = '还没有成绩';
      rows.slice(0,10).forEach((r,i) => {
        const row = table.insertRow();
        [i+1,r.name,R.names[r.key] + ' · ' + (r.level === 11 ? '通关' : '过 ' + r.level + ' 关'),r.score]
          .forEach(text => { row.insertCell().textContent = text; });
      });
    }
    refresh();
    warnIfUnsaved();
    action('返回',back,'primary');
  }

  function result(prize) {
    const cleared = g.phase === 'clear', won = g.phase === 'won';
    show(won ? '全部通关！' : cleared ? '第 ' + (g.level+1) + ' 关通过' :
      g.phase === 'timeout' ? '时间到' : '无牌可消');
    sound(won ? 'win' : cleared ? 'clear' : 'over');
    const p = paragraph('', 'summary');
    const value = document.createElement('b');
    value.textContent = g.score + ' 分';
    p.appendChild(value);
    const gains = [];
    if (g.bonus) gains.push((g.phase === 'timeout' ? '剩余生命' : '过关') + ' +' + g.bonus + ' 分');
    if (prize) gains.push(prize.label);
    p.appendChild(document.createTextNode(gains.join(' · ')));
    if (cleared) {
      action('下一关', () => {
        const next = R.restore(data.round);
        if (next) g = next;
        else R.next(g);
        hide();
      }, 'primary');
      return;
    }
    const input = document.createElement('input');
    input.placeholder = '玩家名（可选）';
    input.setAttribute('aria-label','玩家名');
    input.value = data.name;
    input.maxLength = 16;
    content.appendChild(input);
    const register = action('登记成绩', () => {
      register.disabled = true;
      const row = {name: input.value.trim() || '玩家', mode:g.mode, key:g.key,
        score:g.score, level:won ? 11 : g.level};
      data.name = row.name;
      const pos = data.rows.findIndex(r => r.score < g.score);
      data.rows.splice(pos === -1 ? data.rows.length : pos,0,row);
      const seen = {};
      data.rows = data.rows.filter(r => {
        const id = r.mode + r.key;
        seen[id] = (seen[id] || 0) + 1;
        return seen[id] <= 10;
      });
      save();
      scores(home);
    },'primary');
    input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) register.click(); };
    action('再来一局', () => start(g.mode,g.key));
    action('返回标题', home);
  }

  function settle() {
    if (!held) return;
    const event = held;
    held = null;
    clearTimeout(event.timer);
    V.line(null);
    V.draw(g);
    if (!R.active(g)) { result(event.prize); return; }
    if (event.prize) {
      sound(event.prize.sound);
      V.notice(event.prize.label,true,event.prize.penalty);
    }
    if (event.reshuffled) {
      sound('shuffle');
      V.notice(g.mode === 'casual' ? '免费重排' : '自动洗牌 −1');
    }
  }
  function ready(at = now()) {
    if (!g || modal || held || !R.active(g)) return false;
    R.tick(g,at);
    if (g.phase === 'timeout') { save(); result(); return false; }
    return true;
  }
  function play(i, sounded = false) {
    const at = now();
    if (!ready(at)) return;
    const e = R.pick(g,i,at);
    if (!e) return;
    if (!sounded || (e.sound !== 'select' && e.sound !== 'cancel')) sound(e.sound);
    if (e.path) {
      held = e;
      V.line(e);
      e.timer = setTimeout(settle,115);
      save();
    } else {
      V.draw(g);
      if (e.blocked) V.blocked(e.blocked);
    }
  }
  function tool(hint) {
    if (pointer) return;
    const at = now();
    if (!ready(at)) return;
    const used = hint ? R.hint(g,at) : R.shuffle(g,at,false);
    if (!used) {
      V.notice(hint ? '已标出唯一可消的一对' : '牌面无需洗牌');
      return;
    }
    sound(hint ? 'hint' : 'shuffle');
    V.draw(g);
    save();
  }
  function open(fn) {
    settle();
    if (!ready()) return;
    R.pause(g,now());
    save();
    if (g.phase === 'timeout') { result(); return; }
    fn();
  }

  function cancelPointer() {
    if (pointer) V.aim();
    pointer = null;
  }
  function pathTo(a,b) {
    if (a < 0 || a === b || !g.grid[b]) return null;
    return window.LLK.connect(g.grid,g.cols,g.rows,a,b);
  }
  function down(id,x,y) {
    if (pointer) return;
    // 上一对已在逻辑层结算，快速连点时立即收尾，按新盘面命中。
    settle();
    if (!ready()) return;
    const i = V.hit(x,y);
    if (i < 0) return;
    // 第二张按下即可消除。此时不创建拖动，抬起时不会再点一次。
    if (pathTo(g.selected,i)) { play(i); return; }
    pointer = {id,i,x,y,over:i,drag:false};
    if (g.grid[i]) {
      V.aim(i);
      sound(g.selected === i ? 'cancel' : 'select');
    }
  }
  function destination(x,y) {
    const i = V.hit(x,y);
    if (i < 0) return -1;
    // 只在起手时容忍轻微抖动，已拖动后按真实落点判断。
    if (!pointer.drag && i !== pointer.i && Math.hypot(x-pointer.x,y-pointer.y) < 6) return pointer.i;
    if (i !== pointer.i) pointer.drag = true;
    return i;
  }
  function move(id,x,y) {
    if (!pointer || pointer.id !== id || !g.grid[pointer.i]) return;
    const a = pointer.i, b = destination(x,y);
    if (b === pointer.over) return;
    pointer.over = b;
    if (b < 0) V.aim();
    else if (b === a || !g.grid[b]) V.aim(a);
    else V.aim(a,b,pathTo(a,b));
  }
  function up(id,x,y) {
    if (!pointer || pointer.id !== id) return;
    const a = pointer.i, b = destination(x,y);
    cancelPointer();
    if (b < 0 || modal || held) return;
    if (a !== b) {
      if (!g.grid[a] || !g.grid[b]) return;
      g.selected = a;
    }
    play(b,!!g.grid[a]);
  }
  if (window.PointerEvent) {
    board.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      down(e.pointerId,e.clientX,e.clientY);
      if (pointer) board.setPointerCapture(e.pointerId);
    };
    board.onpointermove = e => move(e.pointerId,e.clientX,e.clientY);
    board.onpointerup = e => up(e.pointerId,e.clientX,e.clientY);
    board.onpointercancel = board.onlostpointercapture = e => {
      if (pointer && pointer.id === e.pointerId) cancelPointer();
    };
  } else {
    function touch(fn) {
      return e => {
        e.preventDefault();
        const touches = e.changedTouches;
        for (let i = 0; i < touches.length; i++) {
          const t = touches[i];
          if (pointer && t.identifier !== pointer.id) continue;
          fn(t.identifier,t.clientX,t.clientY);
          break;
        }
      };
    }
    board.ontouchstart = touch(down);
    board.ontouchmove = touch(move);
    board.ontouchend = touch(up);
    board.ontouchcancel = cancelPointer;
    board.onmousedown = e => { if (!e.button) down(0,e.clientX,e.clientY); };
    window.addEventListener('mousemove',e => move(0,e.clientX,e.clientY));
    window.addEventListener('mouseup',e => up(0,e.clientX,e.clientY));
  }
  board.onclick = e => { if (!e.detail && e.target.dataset.index) play(+e.target.dataset.index); };
  board.oncontextmenu = e => e.preventDefault();
  $('#choose').onclick = () => open(() => choose(resume));
  document.querySelectorAll('[data-mode]').forEach(b => {
    b.onclick = () => { selectMode(b.dataset.mode); save(); };
  });
  document.querySelectorAll('[data-key]').forEach(b => {
    b.onclick = () => newFromTitle(b.dataset.key);
  });
  $('#continue').onclick = () => {
    g = R.restore(data.round);
    if (!g) return;
    R.resume(g,now());
    enter();
  };
  $('#scores').onclick = () => scores(hide);
  $('#help').onclick = () => help(hide);
  $('#settings').onclick = () => settings(hide);
  $('#menu').onclick = () => open(menuScreen);
  $('#hint').onclick = () => tool(true);
  $('#mix').onclick = () => tool(false);
  document.addEventListener('keydown',e => {
    if ((modal || !playlist.hidden) && e.key === 'Tab') {
      const pane = playlist.hidden ? '#dialog' : '#musicPanel';
      const xs = Array.from(document.querySelectorAll('#player button,' + pane + ' button:not([hidden]):not(:disabled),' + pane + ' input'));
      const index = xs.indexOf(document.activeElement);
      if (index < 0 || (e.shiftKey ? index === 0 : index === xs.length - 1)) {
        e.preventDefault();
        xs[e.shiftKey ? xs.length - 1 : 0].focus();
      }
      return;
    }
    if (!playlist.hidden) {
      if (e.key === 'Escape' && !e.repeat) { e.preventDefault(); closeList(); }
      return;
    }
    if (modal) {
      const toggle = content.className === 'menu' && (e.key === 'F7' || e.key === 'p');
      if ((e.key === 'Escape' || toggle) && modal.back && !e.repeat) {
        e.preventDefault();
        modal.back();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!g) {
      const key = {F1:'easy',F2:'normal',F3:'hard'}[e.key];
      if (key) { e.preventDefault(); if (!e.repeat) newFromTitle(key); }
      return;
    }
    const actions = {Escape:'menu',F5:'hint',F6:'mix',F7:'menu',h:'hint',s:'mix',p:'menu'};
    if (actions[e.key]) { e.preventDefault(); if (!e.repeat) $('#' + actions[e.key]).click(); }
  });
  function background() {
    away = true;
    cancelPointer();
    settle();
    if (listPaused) closeList();
    if (g && !modal && g.phase === 'playing') open(menuScreen);
    Object.keys(sounds).forEach(k => sounds[k].pause());
    audio();
  }
  function foreground() {
    if (document.hidden) return;
    away = false;
    audio();
  }
  document.addEventListener('visibilitychange', () => document.hidden ? background() : foreground());
  window.addEventListener('pagehide',background);
  window.addEventListener('blur',background);
  window.addEventListener('pageshow',foreground);
  window.addEventListener('focus',foreground);
  window.addEventListener('resize', () => {
    fitSong();
    cancelPointer();
    settle();
    if (g) V.layout(g);
  });
  setInterval(() => {
    if (!g || modal || held || g.phase !== 'playing') return;
    if (!ready()) return;
    V.clock(g);
    if (now() - lastSave > 5000) save();
  },100);
  home();
  initPlayer();
})();
