/* 单文件发布页的引导代码。13 位编码使用可直接写入 HTML 中 JSON 字符串的 ASCII。
 * Node 回读也用同一套解码和常量还原逻辑。游戏和音频分别就绪，音乐失败不挡棋盘。
 */
function reader(inflate, base64) {
  const abc = Array.from({length:94}, (_,i) => String.fromCharCode(33+i))
    .filter(c => !['<','"','\\'].includes(c)).join('');
  const lookup = new Int16Array(128).fill(-1);
  for (let i=0; i<abc.length; i++) lookup[abc.charCodeAt(i)] = i;

  function bytes(s) {
    // 首符记录尾部补零位，后面每两个字符按低位在前还原 13 位。
    const pad = lookup[s.charCodeAt(0)];
    const size = ((s.length-1)/2*13-pad)/8;
    if (!(s.length%2) || pad<0 || pad>12 || !Number.isInteger(size) || size<0) throw Error('数据长度错误');
    const out = new Uint8Array(size);
    let k=0, acc=0, bits=0;
    for (let i=1; i<s.length; i+=2) {
      const lo=lookup[s.charCodeAt(i)], hi=lookup[s.charCodeAt(i+1)], value=lo+hi*91;
      if (!(lo>=0 && hi>=0 && value<8192)) throw Error('数据编码错误');
      acc |= value << bits;
      bits += 13;
      while (bits>=8 && k<size) {
        out[k++] = acc;
        acc >>>= 8;
        bits -= 8;
      }
    }
    if (acc || k!==size) throw Error('数据尾部错误');
    return out;
  }
  const text = new TextDecoder('utf-8', {fatal:true});
  async function source(block) { return text.decode(await inflate(bytes(block))); }
  async function resources([meta, ...parts]) {
    const json = await source(meta);
    return JSON.parse(json.replace(/@@b(\d+)@@/g, (_,i) => base64(bytes(parts[i]))));
  }
  async function synth(parts) {
    const [lib, proc, wasm, eq] = await Promise.all(parts.map(x => inflate(bytes(x))));
    const common = wasm && base64(wasm), table = eq && text.decode(eq);
    function restore(u) {
      const s = text.decode(u);
      return wasm ? s.replace('@wasm@', () => common).replace('@eq@', () => table) : s;
    }
    return [restore(lib), restore(proc)];
  }
  return {abc, bytes, source, resources, synth};
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = reader;
} else {
  window.__UI_READY = (async () => {
    const el = document.getElementById('llk-pack');
    const {ui, media, synth} = JSON.parse(el.textContent);
    el.remove();
    function toBase64(u) {
      let s = '';
      for (let i=0; i<u.length; i+=32768) s+=String.fromCharCode(...u.subarray(i,i+32768));
      return btoa(s);
    }
    const unpack = reader(async u => {
      const stream = new Blob([u]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }, toBase64);
    function run(code) {
      const script = document.createElement('script');
      script.textContent = code;
      document.body.appendChild(script);
      script.remove();
    }
    window.__SYNTH_READY = unpack.synth(synth).then(([lib,processor]) => {
      window.__SPESSA_PROC = toBase64(new TextEncoder().encode(processor));
      run(lib);
      if (!window.SpessaSynth) throw Error('合成器加载失败');
    });
    window.__SYNTH_READY.catch(() => {});
    const [app, assets] = await Promise.all([unpack.source(ui),unpack.resources(media)]);
    window.ASSETS = assets;
    const [css, scripts] = JSON.parse(app);
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    for (const code of scripts) run(code);
    if (!window.LLK || !window.Music || !document.querySelector('#menubar > div')) throw Error('界面加载失败');
    document.body.style.visibility = '';
  })();
  // 兼容在 window.load 后立即等待素材的诊断脚本。加载器执行后会换成真正的 Promise。
  const pendingBoot = window.__UI_READY.then(() => {
    if (window.__BOOT_READY === pendingBoot) throw Error('音乐加载器未启动');
    return window.__BOOT_READY;
  });
  window.__BOOT_READY = pendingBoot;
  pendingBoot.catch(() => {});
  window.__UI_READY.catch(e => {
    document.body.textContent = '网页解压失败。请试用新版浏览器或未压缩版。' + e.message;
    document.body.style.visibility = '';
    document.body.style.color = 'white';
  });
}
