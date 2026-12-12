/* 坐标继续使用逻辑横盘。每个 DOM 按钮覆盖整个正面，侧面不接收输入。 */
(function (root) {
  'use strict';
  const $ = s => document.querySelector(s);
  const app = $('#game'), board = $('#board'), screen = $('#screen');
  const R = root.TouchRound, A = root.ASSETS;
  const clamp = (min, n, max) => Math.max(min, Math.min(max, n));
  let coords, w, h, gutter, buttons, lastGrid, errorTimer, fontScale, background;
  $('#titleArt').src = A.title;
  $('#credit').src = A.credit;
  app.style.setProperty('--hud', 'url("' + A.hud + '")');
  board.style.setProperty('--images', 'url("' + A.tiles + '")');
  board.style.setProperty('--frames', 'url("' + A.frames + '")');

  function glyph(name) {
    const p = A.hudMeta[name], el = document.createElement('i');
    const px = n => n * fontScale + 'px';
    el.style.width = px(p.w);
    el.style.height = px(p.h);
    el.style.backgroundPosition = px(-p.x) + ' ' + px(-p.y);
    el.style.backgroundSize = px(1713) + ' ' + px(29);
    return el;
  }
  function number(selector, n) {
    const box = $(selector);
    const text = String(n);
    if (box.getAttribute('aria-label') === text && box.dataset.scale === String(fontScale)) return;
    box.textContent = '';
    box.dataset.scale = fontScale;
    box.setAttribute('aria-label',text);
    for (const digit of text) box.appendChild(glyph('d' + digit));
  }

  // 字图按图片中心排。中文回退字体的墨迹中心可能偏离行盒中心，按设备实际基线校正。
  function labelOffset(el, sample) {
    const style = getComputedStyle(el);
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const m = ctx.measureText(sample);
    let above = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    if (!Number.isFinite(above)) {
      // Android 8 的早期 WebView 没有 actualBoundingBoxAscent。
      ctx.fillText(sample,0,40);
      const pixels = ctx.getImageData(0,0,128,64).data;
      let first = 64, last = -1;
      for (let i=3;i<pixels.length;i+=4) {
        if (pixels[i] < 64) continue;
        const y = Math.floor(i/512);
        first = Math.min(first,y);
        last = y;
      }
      if (last < 0) return '0px';
      above = 40 - (first + last + 1)/2;
    }
    const marker = document.createElement('span');
    marker.style.cssText = 'display:inline-block;position:static;width:0;height:0;vertical-align:baseline';
    el.appendChild(marker);
    const r = el.getBoundingClientRect();
    const offset = (r.top + r.bottom)/2 + above - marker.getBoundingClientRect().top;
    marker.remove();
    return Math.round(clamp(-4,offset,4)) + 'px';
  }

  function layout(g) {
    const vw = screen.clientWidth, vh = screen.clientHeight;
    const portrait = root.innerHeight > root.innerWidth, side = !portrait && vh <= 530;
    coords = root.TouchBoard.layout(g.cols, g.rows, portrait);
    const {width,height} = coords;
    const rail = side ? clamp(62,vw * .125,96) : 0;
    const edge = 8;
    const maxWidth = Math.max(width,vw - edge * 2 - (side ? rail + 12 : 0));
    const text = clamp(12, (maxWidth - 48) / 20, 23);
    const row = Math.max(23, Math.ceil(text * 1.38));
    const note = clamp(18, Math.floor(vh * .04), 36);
    const foot = side ? Math.min(vh-16,230) : clamp(44, vh * .068, 54);
    const bottom = side ? 0 : foot + 12;
    const maxHeight = Math.max(height,vh - edge*2 - row*2 - note - bottom);
    // 原版正面 40×50，图案约 32×32。竖屏先缩上下空白到 36，再等比缩小。
    // 右缘、下缘另为 46×56 牌框多留最后一张的侧面。
    const minRatio = portrait ? .9 : 1;
    const dx = Math.min(72,maxWidth/(width+.15),maxHeight/(height+.12)/minRatio);
    const dy = Math.min(dx*1.25,maxHeight/(height+.12));
    w = Math.floor(width*dx);
    h = Math.floor(height*dy);
    const cw = w / width, ch = h / height;
    const bw = w + cw*.15, bh = h + ch*.12;
    const scale = Math.min(cw/40,ch/50);
    const photoW = portrait ? bw : Math.min(maxWidth,573*scale);
    const photoH = portrait ? bh : Math.min(maxHeight,405*scale);
    const areaW = Math.ceil(Math.max(bw,photoW)), areaH = Math.ceil(Math.max(bh,photoH));
    const panelW = Math.min(maxWidth,Math.max(520, areaW, 700*scale));
    const panelH = areaH + 2*row + note;
    app.className = side ? 'side' : '';
    const values = {row, note, foot, rail, text, message:Math.min(text, panelW/23),
      action:clamp(15,panelW/29,19),sprite:Math.min(.9*cw,.98*ch)};
    Object.keys(values).forEach(k => app.style.setProperty('--' + k, values[k] + 'px'));
    app.style.width = (panelW + (side ? rail + 12 : 0)) + 'px';
    app.style.height = (panelH + bottom) + 'px';
    $('#panel').style.width = panelW + 'px';
    function size(selector, x, width, height) {
      const el = $(selector);
      el.style.left = x + 'px';
      el.style.width = width + 'px';
      el.style.height = height + 'px';
    }
    size('#field',0,areaW,areaH);
    size('#photo',Math.floor((areaW-photoW)/2),photoW,photoH);
    size('#well',Math.floor((areaW-bw)/2),w,h);
    gutter = Math.min(5, cw * .15);
    fontScale = Math.min(1.25,text/20);
    board.textContent = '';
    buttons = [];
    const nodes = document.createDocumentFragment();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = coords.cell(x, y);
      const b = buttons[i] = document.createElement('button');
      b.style.width = cw + 'px';
      b.style.height = ch + 'px';
      b.style.left = x * cw + 'px';
      b.style.top = y * ch + 'px';
      b.dataset.index = i;
      nodes.appendChild(b);
    }
    board.appendChild(nodes);
    lastGrid = [];
    draw(g);
    $('#stats').style.setProperty('--label-y',labelOffset($('#stage span'),'第关得分'));
    $('#choose span').style.top = labelOffset($('#choose span'),'计时困难');
    $('#rule').style.top = labelOffset($('#rule'),'不变化');
  }

  function clock(g) {
    const timed = g.mode === 'timed';
    const remaining = Math.max(0, Math.ceil(g.timeMax - g.timeUsed / 1000));
    const left = root.LLK.countLeft(g.grid) / 2;
    const seconds = remaining % 60;
    const text = timed ? Math.floor(remaining / 60) + ':' + (seconds < 10 ? '0' : '') + seconds : left + ' 对';
    if ($('#digits').textContent !== text) {
      $('#digits').textContent = text;
      $('#extra').textContent = timed && remaining > g.timeMax ? '+' + (remaining - g.timeMax) + '秒' : '';
      $('#panel').classList.toggle('low', timed && remaining <= 10);
      const portion = timed ? Math.min(1, remaining / g.timeMax) : 2 * left / g.grid.length;
      // 从右向左遮住原有颜色，低时间只剩红色。
      $('#meter div').style.width = (100 * (1-portion)) + '%';
    }
  }

  function draw(g) {
    const bg = 'MAIN' + (g.key === 'normal' ? 1 : 0) + '_s' + g.level;
    if (bg !== background) {
      $('#photo').style.backgroundImage = 'url("' + A.bg[bg] + '")';
      background = bg;
    }
    board.style.setProperty('--normal', g.tint * 20 + '%');
    board.style.setProperty('--hint', ((g.tint + 2) % 6) * 20 + '%');
    $('#choose span').textContent = (g.mode === 'casual' ? '休闲 ' : '计时 ') + R.names[g.key];
    number('#level',g.level+1);
    $('#rule').textContent = coords.names[g.level];
    number('#score',g.score);
    $('#hints').textContent = g.hints;
    $('#lives').textContent = g.lives;
    $('#hint').disabled = !g.hints || !R.active(g);
    $('#mix').disabled = !g.lives || !R.active(g) || root.LLK.countLeft(g.grid) <= 2;
    $('#digits').textContent = '';
    clock(g);
    g.grid.forEach((pic,i) => {
      const b = buttons[i], picked = g.selected === i, hint = g.hint && g.hint.includes(i);
      const state = (hint ? 'hinted ' : '') + (picked ? 'picked' : '');
      if (lastGrid[i] === pic && b.className === state) return;
      if (lastGrid[i] !== pic) {
        b.textContent = '';
        b.disabled = !pic;
        if (pic) {
          b.innerHTML = '<span class="tile"></span><span class="face"></span>';
          b.lastChild.style.backgroundPosition = ((pic - 1) % 9 * 12.5) + '% ' + (Math.floor((pic - 1) / 9) * 25) + '%';
        }
        lastGrid[i] = pic;
      }
      b.className = state;
      if (pic) {
        const [x,y] = coords.point(i);
        b.setAttribute('aria-label', (y+1) + '行' + (x+1) + '列，图案' + root.LLK.kindOf(pic) + (hint ? '，提示' : ''));
        b.setAttribute('aria-pressed', String(picked));
      } else {
        b.removeAttribute('aria-label');
        b.removeAttribute('aria-pressed');
      }
    });
  }

  function trace(path) {
    const points = path ? coords.path(path,w,h,gutter).map(p=>p.join(',')).join(' ') : '';
    $('#line').querySelectorAll('polyline').forEach(p => p.setAttribute('points', points));
  }
  function line(result) {
    trace(result && result.path);
    if (result) result.pair.forEach(i => buttons[i].classList.add('linked'));
  }

  function blocked(pair) {
    clearTimeout(errorTimer);
    pair.forEach(i => buttons[i].classList.add('blocked'));
    errorTimer = setTimeout(() => buttons.forEach(b => b.classList.remove('blocked')), 280);
  }

  function notice(text, prize = false, penalty = false) {
    const area = $('#notice');
    if (!text) { area.textContent = ''; return; }
    // 普通提示与特殊事件分开计时。新奖项重新轻弹，旧计时器只能移除自己的节点。
    const kind = prize ? 'prize' : 'tip';
    const old = area.querySelector('.' + kind);
    if (old) old.remove();
    const el = document.createElement('span');
    el.className = kind;
    if (penalty) el.classList.add('penalty');
    el.textContent = text;
    area.insertBefore(el,prize ? area.firstChild : null);
    setTimeout(() => el.remove(),prize ? 4000 : 1650);
  }

  function hit(x, y) {
    const r = board.getBoundingClientRect();
    return coords.cell(Math.floor((x-r.left) * coords.width / r.width), Math.floor((y-r.top) * coords.height / r.height));
  }

  let pressed, target;
  function aim(start, end, path) {
    if (pressed) pressed.classList.remove('pressed');
    if (target) target.classList.remove('aim','reachable');
    pressed = buttons[start];
    target = buttons[end];
    if (pressed) pressed.classList.add('pressed');
    if (target) {
      target.classList.add('aim');
      target.classList.toggle('reachable', !!path);
    }
    trace(path);
  }
  root.TouchView = {layout, clock, draw, line, blocked, notice, hit, aim};
})(window);
