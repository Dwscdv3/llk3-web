/* node work/test_touch.js。独立检查触屏版规则，既不加载浏览器也不写玩家存档。 */
'use strict';
const assert = require('node:assert/strict');
const {source} = require('../tools/web_pack.cjs');
const win = {__EDITION:'enhanced'};
let seed = 151;
function rng() {
  seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const math = Object.create(Math,{random:{value:rng}});
for (const file of ['core.js','enhanced/board.js','enhanced/round.js'])
  new Function('window','module','Math',source(file))(win,undefined,math);
const {LLK:L, TouchRound:R, TouchBoard:B} = win;
const snapshot = g => R.restore(JSON.parse(JSON.stringify(R.snapshot(g))));
const count = g => L.countLeft(g.grid);
// 让两个后端共用的控制器收到连续曲尾通知，不等待整首曲目的时长。
async function checkMusic() {
  let ended, current, time, volume;
  const blank = new ArrayBuffer(0);
  const player = {
    ASSETS:{dls:blank,midi:{},musicProfile:'standard'}, AudioContext:class {
      state = 'running';
      resume(){ return Promise.resolve(); }
      createGain(){ return {gain:{},connect(){}}; }
      createWaveShaper(){ return {connect(){}}; }
    },
    createMusicDriver(ctx,bank,list,onEnd,fail,out) {
      assert.equal(list.length,17);
      ended = onEnd;
      return {
        select(i,start=0){ current = list[i].fileName; time=start; out.tune(i); volume=out.input.gain.value; },
        duration:()=>0, position:()=>time, seek(t){ time=t; }, resume(){},pause(){}
      };
    }
  };
  new Function('window',source('enhanced/player.js'))(player);
  const m = player.Music, ids = Object.keys(m.titles);
  ids.forEach(id=>player.ASSETS.midi[id] = blank);
  m.setMode();
  assert.equal(m.mode(),'shuffle');
  m.seek(37.5);
  assert.equal(m.state(),'idle');
  assert.equal(m.position(),37.5);
  m.play();
  await m.init();
  assert.equal(time,37.5);
  m.choose('102');
  assert.equal(m.position(),0);
  assert.ok(volume<1);
  m.choose('114');
  assert.ok(volume>1);
  m.seek(87.1);
  assert.equal(time,87.1);
  m.seek(-1);
  assert.equal(time,0);
  m.seek(500);
  assert.ok(time<=m.duration() && time>189);
  let last;
  for (let j=0;j<20;j++) {
    const round = new Set();
    for (let i=0;i<17;i++) {
      assert.equal(current,m.currentSong()+'.mid');
      assert.notEqual(current,last);
      round.add(current);
      last = current;
      ended();
    }
    assert.equal(round.size,17);
  }
  m.choose('117');
  m.setMode('order');
  assert.equal(current,'117.mid');
  ended();
  assert.equal(current,'101.mid');
  m.setMode('one');
  ended();
  assert.equal(current,'101.mid');
  console.log('OK 17 首随机播放 20 轮无漏曲、顺序回绕、单曲循环');
}
checkMusic().catch(e=>{ console.error(e); process.exitCode=1; });
// 用真实控制器的按下、移动、松手分支驱动固定棋盘，隔离 DOM 和音频设备。
{
  const ui = source('enhanced/ui.js');
  const script = ui.slice(ui.indexOf('  function settle()'),ui.indexOf('  if (window.PointerEvent)'));
  const g = R.create('casual','easy');
  g.grid.set([2,2,3,3,4,4]);
  const sounds = [];
  let preview;
  const view = {
    hit(x){ return x < 0 ? -1 : Math.floor(x/40); },
    aim(...args){ preview = args; },
    draw(){}, line(){}, notice(){}
  };
  const p = new Function('window','g','R','V','sound',`
    let modal, held, pointer;
    const now = () => 10, save = () => {}, audio = () => {}, setTimeout = () => {};
    ${script}
    return {down, move, up, cancelPointer};
  `)(win,g,R,view,key=>sounds.push(key));
  p.down(1,39,20);
  assert.deepEqual(preview,[0]);
  assert.deepEqual(sounds,['select']);
  p.up(1,41,20);
  assert.equal(g.selected,0);
  assert.equal(sounds.length,1);
  p.down(1,60,20);
  assert.equal(count(g),82);
  assert.equal(sounds[1],'match');
  p.up(1,100,20);
  assert.equal(g.selected,-1);
  p.down(1,100,20);
  p.move(1,140,20);
  assert.deepEqual(preview.slice(0,2),[2,3]);
  assert.ok(preview[2].length >= 2);
  assert.equal(count(g),82);
  p.up(1,140,20);
  assert.equal(count(g),80);
  p.down(1,180,20);
  p.move(1,220,20);
  p.up(1,-1,20);
  assert.deepEqual(preview,[]);
  p.down(1,180,20);
  p.cancelPointer();
  p.up(1,220,20);
  assert.equal(count(g),80);
  assert.equal(g.selected,-1);
  console.log('OK 按下反馈、即时消除、拖连预览、松手结算、防抖及取消');
}
const first = g => L.firstPair(g.grid,g.cols,g.rows);
function pick(g,a,b,t = 100) {
  R.pick(g,a,t);
  return R.pick(g,b,t);
}

// 每档在初始资源下的精确区间、名称和效果。
{
  const labels = ['超级大奖 · 洗牌 +2','头奖 · 提示 +3','二奖 · 洗牌 +1','三奖 · 得分 +2500',
    '普奖 · 得分 +1000','不错喔 · 提示 +2','普奖 · 提示 +1','安慰奖 · 时间 +7 秒',
    '倒扣 · 时间 −7 秒','倒扣 · 提示 −1','倒扣 · 洗牌 −1'];
  const initial = R.create('timed','easy');
  assert.deepEqual(R.eventWeights(initial,false),[2,3,6,9,14,14,18,18,6,8,2]);
  let start = 0;
  L.EVENTS.forEach(({p,effect},i) => {
    const g = {...initial}, rolls = [0,(start+p/2)/100];
    const prize = R.reward(g,()=>rolls.shift());
    assert.equal(prize.label,labels[i]);
    assert.equal(prize.penalty,i>=8);
    assert.equal(prize.sound==='ev_bad',i>=8);
    assert.equal(g.hints,initial.hints+(effect.hints||0));
    assert.equal(g.lives,initial.lives+(effect.lives||0));
    assert.equal(g.score,effect.score||0);
    assert.equal(g.timeUsed,0-(effect.time||0)*1000);
    start+=p;
  });
}
{
  const near = (x,y) => assert.ok(Math.abs(x-y)<1e-9,x+' != '+y);
  for (const key of Object.keys(L.DIFF)) for (const mode of ['timed','casual']) {
    const g = R.create(mode,key), d = L.DIFF[key];
    const base = R.eventWeights(g,false);
    for (const left of [1,7,7.001,(7+d.time)/2,d.time,d.time+60])
      for (let h=0;h<=d.hints+1;h++) for (let l=0;l<=d.lives+1;l++) for (const pity of [false,true]) {
        g.hints=h; g.lives=l; g.timeUsed=(d.time-left)*1000;
        const w=R.eventWeights(g,pity);
        near(w.reduce((a,b)=>a+b),100);
        assert.ok(w.every(x=>x>=0));
        near(w[7]+w[8],mode==='timed'?24:0);
        near(w[8],mode==='casual'||pity ? 0 : 6*Math.min(1,Math.max(0,(left-7)/(d.time-7))));
        near(w[9],pity ? 0 : Math.min(8,8*h/d.hints));
        near(w[10],pity ? 0 : Math.min(2,2*l/d.lives));
        for (const i of [1,5,6]) near(w[i]-base[i],(8-w[9])*L.EVENTS[i].p/35);
        for (const i of [0,2]) near(w[i]-base[i],(2-w[10])*L.EVENTS[i].p/8);
        near(w[3],base[3]); near(w[4],base[4]);
      }
    const protectedGame = {...g,dry:15,hints:d.hints,lives:d.lives};
    const hit = R.reward(protectedGame,()=>1-Number.EPSILON);
    assert.ok(hit.pity && !hit.penalty);
  }
  // 消除前正好 7 秒。若先返还 4 秒再抽，这次会误中减时。
  const g=R.create('timed','easy'), [a,b]=first(g), rolls=[0,.89999];
  R.pick(g,a,0);
  const hit=R.pick(g,b,193000,()=>rolls.shift());
  assert.equal(hit.prize.label,'安慰奖 · 时间 +7 秒');
  assert.equal(g.timeUsed,182000);
}
console.log('OK 11 档事件、动态权重、7 秒保护、零道具、溢出和正面保底');

for (const key of Object.keys(L.DIFF)) {
  const {cols,rows,hints} = L.DIFF[key], pairs = cols*rows/2;
  const p = R.odds[key], waits = [0];
  for (let n=1;n<=pairs;n++) {
    // 对首次中奖位置枚举，剩下的 n-i 对是新的独立子问题。
    let expected = 0;
    for (let i=1;i<=Math.min(n,R.limit);i++)
      expected += (1-p)**(i-1)*(i===R.limit ? 1 : p)*(1+waits[n-i]);
    waits.push(expected);
  }
  assert.ok(Math.abs(waits[pairs]-hints)<1e-10);
  const r = R.create('casual',key);
  for (let n=1;n<=R.limit*2;n++) {
    const hit = R.reward(r,()=>.99999);
    assert.equal(!!hit,n%R.limit===0);
    if (hit) assert.ok(hit.pity);
  }
  assert.equal(r.timeUsed,0);
  const last = new Set();
  for (let n=0;n<25;n++) {
    const g = R.create('timed',key);
    assert.ok(first(g));
    last.add(g.grid[g.grid.length-1]);
    assert.deepEqual([...g.grid].sort(),[...L.dealSeq(cols*rows)].sort());
  }
  assert.ok(last.size>1);
  for (const portrait of [false,true]) {
    const map = B.layout(cols,rows,portrait);
    const size = [map.width*40,map.height*45];
    for (let i=0;i<cols*rows;i++) {
      const [x,y] = map.point(i);
      const col = i%cols, row = Math.floor(i/cols);
      assert.deepEqual([x,y],portrait ? [rows-1-row,col] : [col,row]);
      assert.equal(map.cell(x,y),i);
      assert.deepEqual(map.path([{x:i%cols+1,y:Math.floor(i/cols)+1}],...size,4),[[x*40+20,y*45+22.5]]);
    }
    const corners = [[-4,-4],[size[0]+4,-4],[size[0]+4,size[1]+4],[-4,size[1]+4]];
    assert.deepEqual(map.path([{x:0,y:0},{x:cols+1,y:0},{x:cols+1,y:rows+1},{x:0,y:rows+1}],...size,4),
      portrait ? [corners[1],corners[2],corners[3],corners[0]] : corners);
  }
  // 用单张牌穷举每格重排终点，检查关卡名描述的实际方向。奇数列的中央列属于左半区。
  const map = B.layout(cols,rows,true);
  assert.deepEqual(map.names,['不变化','向左','向上','左右分离','上下分离','左右集中',
    '上下集中','左下右上','上左下右','向外扩散','向内集中']);
  const midX = Math.ceil(map.width/2), midY = Math.floor(map.height/2);
  for (let i=0;i<cols*rows;i++) {
    const grid = new Int8Array(cols*rows);
    grid[i] = 1;
    const [x,y] = map.point(i);
    const left = x<midX, top = y<midY;
    const edgeX = left ? 0 : map.width-1, edgeY = top ? 0 : map.height-1;
    const centerX = left ? midX-1 : midX, centerY = top ? midY-1 : midY;
    const targets = [[x,y],[0,y],[x,0],[edgeX,y],[x,edgeY],[centerX,y],[x,centerY],
      [x,left ? map.height-1 : 0],[top ? 0 : map.width-1,y],[edgeX,edgeY],[centerX,centerY]];
    targets.forEach((target,level) => {
      const dest = L.reflow(level,grid,cols,rows).grid.indexOf(1);
      assert.deepEqual(map.point(dest),target,key+' '+map.names[level]+' '+i);
    });
  }
  console.log('OK',key,'旋转、外圈、11 关方向、发牌、保底、每关期望',waits[pairs].toFixed(8));
}

// 计时、超时和恢复。后台经过一天不应影响时间。
{
  const g = R.create('timed','easy');
  R.tick(g,100000);
  assert.equal(g.timeUsed,0);
  const [a,b] = first(g);
  R.pick(g,a,100000);
  R.pause(g,100500);
  const old = JSON.stringify(g);
  R.pick(g,b,110000);
  R.hint(g,110000);
  R.shuffle(g,110000,false);
  assert.equal(JSON.stringify(g),old);
  R.resume(g,86500500);
  R.pick(g,b,86500501,()=>.99);
  assert.equal(g.timeUsed,-1499);
  const s = snapshot(g);
  assert.equal(s.phase,'paused');
  assert.equal(s.timeUsed,-1499);
  assert.deepEqual(s.grid,g.grid);
  const broken = R.snapshot(g);
  broken.grid[broken.grid.findIndex(Boolean)] = 0;
  assert.equal(R.restore(broken),null);
  R.resume(s,1);
  R.tick(s,201500);
  assert.equal(s.phase,'timeout');
  assert.equal(s.score,10 + 50*2);
  R.tick(s,400000);
  assert.equal(s.score,110);
  assert.equal(snapshot(s),null);
}
{
  const g = R.create('timed','hard');
  const [a,b] = first(g);
  R.pick(g,a,0);
  R.pick(g,b,230000,()=>.99);
  assert.equal(g.timeUsed,226000);
  g.dry = 15;
  R.reward(g,()=>.999);
  assert.equal(g.timeUsed,219000);
  assert.equal(g.dry,0);
}
console.log('OK 计时边界、暂停、存档保护与加时溢出');

// 同一盘死局分别扣命、终局和免费重排，随机源退化也必须恢复可连。
for (const mode of ['timed','casual']) for (const lives of [0,1]) {
  const g = R.create(mode,'easy');
  g.grid.fill(0);
  // 左上 2×2 只剩对角同类，直角和所有两折路均不通。
  g.grid[0] = g.grid[13] = 1;
  g.grid[1] = g.grid[12] = 2;
  g.grid[70] = g.grid[71] = 5;
  g.lives = lives;
  const e = pick(g,70,71);
  const dead = !lives && mode === 'timed';
  assert.equal(g.phase,dead?'stuck':'playing');
  assert.equal(!!e.reshuffled,!dead);
  assert.equal(g.lives,mode==='timed'?0:lives);
  if (dead) {
    assert.equal(first(g),null);
    const rescue = B.shuffled(g.grid,g.cols,g.rows,()=>.999999);
    assert.ok(L.firstPair(rescue,g.cols,g.rows));
    assert.deepEqual([...rescue].map(Boolean),[...g.grid].map(Boolean));
  } else assert.ok(first(g));
}
{
  const g = R.create('timed','normal');
  g.grid.fill(0);
  g.grid[6] = g.grid[10] = 1;
  assert.ok(R.hint(g,20));
  assert.equal(R.hint(g,30),false);
  assert.equal(g.hints,5);
  assert.equal(R.shuffle(g,40,false),false);
  assert.equal(g.lives,3);
  pick(g,6,10,45);
  assert.equal(g.phase,'clear');
  const s = snapshot(g);
  assert.equal(g.level,0);
  assert.equal(s.level,1);
  assert.equal(s.phase,'ready');
  R.next(g);
  assert.equal(g.last,null);
  R.next(g);
  assert.equal(g.level,1);
  R.hint(g,9e6);
  R.tick(g,9e6+17);
  assert.equal(g.timeUsed,17);
}
console.log('OK 两种模式死局、洗牌保底、重复提示与关间恢复');

for (const mode of ['timed','casual']) for (const key of Object.keys(L.DIFF)) {
  const g = R.create(mode,key);
  let t=0, actions=0;
  for (let level=0;level<11;level++) {
    if (level) R.next(g);
    assert.equal(g.level,level);
    assert.equal(g.timeUsed,0);
    assert.equal(g.dry,0);
    if (mode==='timed') g.lives = 99; // 专测 11 关链路，正常生命耗尽另测。
    else g.lives = 0;
    R.hint(g,t);
    while (count(g)) {
      const before = count(g);
      const [a,b] = first(g);
      const e = pick(g,a,b,t+=5);
      assert.ok(e.path.length>=2 && e.path.length<=4);
      assert.equal(count(g),before-2);
      if (g.hint) assert.ok(L.connect(g.grid,g.cols,g.rows,...g.hint));
      if (mode==='casual') assert.equal(g.timeUsed,0);
      assert.ok(g.hints>=0 && g.lives>=0);
      actions++;
    }
    assert.equal(g.phase,level===10?'won':'clear');
    assert.equal(g.bonus,L.clearBonus(level,mode==='timed'?Math.ceil(g.timeMax-g.timeUsed/1000):0,g.lives,g.hints));
  }
  assert.equal(R.snapshot(g),null);
  assert.equal(actions,g.cols*g.rows/2*11);
  console.log('OK',mode,key,'11 关',actions,'对');
}
