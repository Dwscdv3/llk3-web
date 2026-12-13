"""把 core.js / ui.js / 素材全部注入模板，产出单文件网页游戏。

用法：
    py -3.11 tools/build_web.py --release            → 一次构建并校验两个版本各两档，共四页
    py -3.11 tools/build_web.py                      → web/连连看3-忠实复刻版.html（忠实复刻版，原图、WAV、FLAC）
    py -3.11 tools/build_web.py --edition=enhanced   → web/连连看3-现代重制版.html
    py -3.11 tools/build_web.py --edition=enhanced --min → web/连连看3-现代重制版.min.html
    py -3.11 tools/build_web.py --android8           → web/连连看3-现代重制版-Android8.html
    py -3.11 tools/build_web.py --lossless           → web/_precise.html（比对用，素材一律无损 PNG、不缩放）
    py -3.11 tools/build_web.py --full-dls           → 波表不裁，内嵌整份 gm.dls（排查音色用）

正式文件默认用 Node、esbuild、ffmpeg 打包。--plain 保留原模板调试路径并另存 -plain.html。
减体积的四组独立开关（可任意组合，产物名自动带后缀）：
    --img=avif            图片改 AVIF（默认保留原图）；--img-q=42 质量
    --img-keep=a,b|all|none   AVIF 时这些图仍走无损/原格式，可选
                          tiles frames title pause cpsline helpdiag splash hud help
                          （默认 ico,dlgWarn；hud 是 HUD 数字条、help 是说明档截图，
                           这两处 q50 会糊，要保真就显式加上）
    --audio=aac           PCM 改 AAC（默认 wav）；   --aac-kbps=48 码率
    --dls=aac             波表采样改用一条 AAC 流（骨架保持原布局，运行时回填 PCM）；
                          --dls-aac-kbps=48 码率
    --gz[=dls,midi,lib,proc,help]  这些资源先 deflate-raw 再 base64，运行时用原生
                          DecompressionStream 解（裸 --gz 等于全部五项）。
                          help 只压说明档的正文（12 页 htm，图还是原来的 q42 AVIF，
                          一个字节都不重编码），打开说明窗时读的是已还原的字符串。
    --full-dls            关掉波表裁剪
  例：--edition=enhanced --img=avif --audio=aac --dls=aac --gz → 连连看3-现代重制版.min.html

两版共用 core.js。现代重制版的页面、回合和交互独立放在 web/src/enhanced/。
波表默认按 17 首曲目裁子集（见 tools/gm_subset.py），3 360 KB → 1 580 KB。
正式输出：web/连连看3-版本名.html 和 web/连连看3-版本名.min.html
"""
import base64
import glob
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import zlib
import tempfile

from PIL import Image

import chm_help
import dls_aac
import gm_subset

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, 'extracted', 'images')
TMP = None
EDITIONS = {'faithful': '忠实复刻版', 'enhanced': '现代重制版'}
TILE_W, TILE_H = 40, 50
GZ_PARTS = ('dls', 'midi', 'lib', 'proc', 'help')

OPT = {
    'edition': 'faithful', 'lossless': False, 'full_dls': False,
    'img': 'original', 'img_q': 42, 'jpg_q': 78,
    'img_keep': {'ico', 'dlgWarn'},
    'audio': 'wav', 'aac_kbps': 48,
    'dls': 'pcm', 'dls_kbps': 48, 'dls_enc': 'ffmpeg', 'dls_he': False, 'dls_vbr': None,
    'gz': set(), 'plain': False, 'android8': False,
}
IMG_KEYS = ('tiles', 'frames', 'title', 'pause', 'cpsline', 'helpdiag', 'splash', 'hud', 'help')

HELP = """用法：py -3.11 tools/build_web.py [开关...]

版本
  --edition=faithful|enhanced   忠实复刻版 / 现代重制版（默认 faithful）
  --release                     构建四份正式页，全部通过 check_built.js 后逐文件原子替换
  --android8                    单独构建安卓 8 WebView 兼容现代重制版（固定素材和音频配置）
  --plain                       调试用，关闭发布打包，另存 -plain.html
  --min                         有损档 .min.html（AVIF 图片、AAC 音效和波表）
  正式两档均用 esbuild、deflate-raw、13 位编码和合成器去重。PCM 子集用 FLAC 无损存储。
  默认正式档不做有损转码。--lossless 是独立的像素比对页，不含音乐。
  --lossless                    无损素材构建，输出 web/_precise.html，供像素比对
                                 （会强制关掉 --img / --audio / --gz）

图片
  --img=original|jpeg|avif      默认原图；jpeg 二次编码；avif 走 ImageMagick 编码
  --img-q=42                    AVIF 的质量（默认 42）
  --img-keep=a,b|csv            avif 时这些仍然走无损 PNG，可选：
                                %s
                                默认 ico,dlgWarn

音频
  --audio=wav|aac               默认 wav（原样内嵌）
  --aac-kbps=48                 AAC 码率（默认 48）

通用压缩（浏览器原生 DecompressionStream('deflate-raw')，零解码器体积）
  --gz                          全部大块都压：%s
  --gz=dls,midi,lib,proc,help   只压指定的几块；--gz=none 关掉
      dls   波表（最值）
      midi  17 首 MIDI
      lib   合成器 spessasynth.min.js 源码
      proc  AudioWorklet 处理器源码
      help  说明档 12 页正文（图不动，q42 AVIF 原样）

波表
  --dls=pcm|aac                默认 pcm（deflate 后内嵌）；aac 把采样搬进一条 AAC 流，
                               运行时解码回填（--dls-aac-kbps=48）
  --dls-enc=ffmpeg|qaac        AAC 编码器（默认 ffmpeg 内置；qaac 是 Apple CoreAudio）
  --dls-he                     用 HE-AAC（SBR），仅 qaac：核心降到 11 025、输出仍是 22 050
  --dls-vbr=45                 qaac 的 VBR 质量（0~127），给了就忽略 --dls-aac-kbps
  --full-dls                    不裁子集，用整份 gm.dls（默认裁，见 tools/gm_subset.py）

输出名：web/连连看3-<忠实复刻版|现代重制版>[.min].html
""" % (' / '.join(IMG_KEYS), ' / '.join(GZ_PARTS))


def parse_args(argv):
    if '--min' in argv:
        if any(a != '--min' and not a.startswith('--edition=') for a in argv):
            raise SystemExit('--min 只与 --edition 配合使用')
        argv = [a for a in argv if a != '--min'] + ['--img=avif', '--audio=aac', '--dls=aac', '--gz']
    if '--android8' in argv:
        if set(argv) - {'--android8', '--edition=enhanced'}:
            raise SystemExit('--android8 使用独立的现代重制版配置')
        OPT.update(edition='enhanced', android8=True, plain=True)
        return
    for a in argv:
        if a == '--plain':
            OPT['plain'] = True
        elif a == '--lossless':
            OPT['lossless'] = True
        elif a == '--full-dls':
            OPT['full_dls'] = True
        elif a in ('-h', '--help'):
            print(HELP)
            raise SystemExit(0)
        elif a.startswith('--img-keep='):
            v = a.split('=', 1)[1].strip()
            if v in ('', 'none'):
                OPT['img_keep'] = set()
            elif v == 'all':
                OPT['img_keep'] = set(IMG_KEYS)
            else:
                parts = set(p.strip() for p in v.split(',') if p.strip())
                bad = parts - set(IMG_KEYS)
                if bad:
                    raise SystemExit('--img-keep 不认识的项 %s，可选：%s'
                                     % (', '.join(sorted(bad)), ' / '.join(IMG_KEYS)))
                OPT['img_keep'] = parts
        elif a.startswith('--edition='):
            v = a.split('=', 1)[1].strip()
            if v not in EDITIONS:
                raise SystemExit('未知版本 %r，可选：%s' % (v, ' / '.join(EDITIONS)))
            OPT['edition'] = v
        elif a.startswith('--img='):
            v = a.split('=', 1)[1].strip()
            if v not in ('original', 'jpeg', 'avif'):
                raise SystemExit('--img 只支持 original / jpeg / avif')
            OPT['img'] = v
        elif a.startswith('--img-q='):
            OPT['img_q'] = int(a.split('=', 1)[1])
        elif a.startswith('--audio='):
            v = a.split('=', 1)[1].strip()
            if v not in ('wav', 'aac'):
                raise SystemExit('--audio 只支持 wav / aac')
            OPT['audio'] = v
        elif a.startswith('--aac-kbps='):
            OPT['aac_kbps'] = int(a.split('=', 1)[1])
        elif a.startswith('--dls='):
            v = a.split('=', 1)[1].strip()
            if v not in ('pcm', 'aac'):
                raise SystemExit('--dls 只支持 pcm / aac')
            OPT['dls'] = v
        elif a.startswith('--dls-aac-kbps='):
            OPT['dls_kbps'] = int(a.split('=', 1)[1])
        elif a.startswith('--dls-enc='):
            v = a.split('=', 1)[1].strip()
            if v not in ('ffmpeg', 'qaac'):
                raise SystemExit('--dls-enc 只支持 ffmpeg / qaac')
            OPT['dls_enc'] = v
        elif a == '--dls-he':
            OPT['dls_he'] = True
        elif a.startswith('--dls-vbr='):
            OPT['dls_vbr'] = int(a.split('=', 1)[1])
        elif a == '--gz':
            OPT['gz'] = set(GZ_PARTS)
        elif a.startswith('--gz='):
            v = a.split('=', 1)[1].strip()
            if v in ('', 'all'):
                OPT['gz'] = set(GZ_PARTS)
            elif v == 'none':
                OPT['gz'] = set()
                OPT['plain'] = True
            else:
                parts = set(p.strip() for p in v.split(',') if p.strip())
                bad = parts - set(GZ_PARTS)
                if bad:
                    raise SystemExit('--gz 不认识的项 %s，可选：%s' % (', '.join(sorted(bad)), ' / '.join(GZ_PARTS)))
                OPT['gz'] = parts
        else:
            raise SystemExit('不认识的参数 %r（用 --help 看用法）' % a)


def dls_tag():
    """波表 AAC 的后缀：编码器 / 码率或 VBR / 是否 HE。"""
    t = 'aac' if OPT['dls_enc'] == 'ffmpeg' else 'aacq'
    if OPT['dls_vbr'] is not None:
        t += 'v%d' % OPT['dls_vbr']
    else:
        if OPT['dls_kbps'] != 48:
            t += '%d' % OPT['dls_kbps']
    if OPT['dls_he']:
        t += 'he'
    return t


def packed_release():
    return not (OPT['plain'] or OPT['lossless']) and (not OPT['gz'] or OPT['gz'] == set(GZ_PARTS))


def out_name():
    if OPT['android8']:
        return '连连看3-%s-Android8.html' % EDITIONS['enhanced']
    if OPT['lossless']:
        return '_precise.html'
    suf = '-jpeg' if OPT['img'] == 'jpeg' else ''
    if OPT['img'] == 'avif':
        suf += '-avif' if OPT['img_q'] == 42 else '-avif%d' % OPT['img_q']
    if OPT['audio'] == 'aac':
        suf += '-aac' if OPT['aac_kbps'] == 48 else '-aac%d' % OPT['aac_kbps']
    if OPT['dls'] == 'aac':
        suf += '-dls' + dls_tag()
    if OPT['gz']:
        suf += '-gz'
    if OPT['full_dls']:
        suf += '-full'
    if OPT['gz'] and OPT['gz'] != set(GZ_PARTS):
        suf += '-' + '-'.join(sorted(OPT['gz']))
    if OPT['img'] == 'avif' and OPT['img_keep'] != {'ico', 'dlgWarn'}:
        suf += '-keep-' + ('-'.join(sorted(OPT['img_keep'])) or 'none')
    if OPT['plain']:
        suf += '-plain'
    if suf in ('-avif-aac-dlsaac', '-avif-aac-dlsaac-gz'):
        suf = '.min'
    return '连连看3-%s%s.html' % (EDITIONS[OPT['edition']], suf)


# --gz 时注入的加载器：把波表 / MIDI / worklet / 合成器源码用浏览器原生
# DecompressionStream('deflate-raw') 解开，再把 ASSETS 还原成普通 base64 字符串，
# 这样 music.js / ui.js 的下游代码一行都不用改。页面结构照常先画出来，解压在后台跑。
LZ_LOADER = """<script>
/* ---- 压缩版加载器（--gz）：大块资源是 deflate-raw + base64 ---- */
window.__BOOT_READY = (function () {
  if (typeof DecompressionStream !== 'function') {
    return Promise.reject(new Error('浏览器不支持 DecompressionStream（需 Chrome 80+ / Firefox 113+ / Safari 16.4+）'));
  }
  var A = window.ASSETS || {};
  function toBytes(s) {
    var b = atob(s), u = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }
  function toB64(u) {
    var s = '', C = 0x8000;
    for (var i = 0; i < u.length; i += C) s += String.fromCharCode.apply(null, u.subarray(i, i + C));
    return btoa(s);
  }
  function un(gz) {
    return new Response(new Blob([toBytes(gz)]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw')))
      .arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  /* 解 AAC 采样流。必须把上下文速率钉在 22050 —— WebAudio 的 decodeAudioData
     会把结果重采样到上下文速率（默认 48000），那样帧数就全对不上了。 */
  function decodeSamples(b64) {
    var C = window.AudioContext || window.webkitAudioContext;
    var u = toBytes(b64);
    var c = new C({ sampleRate: 22050 });
    return c.decodeAudioData(u.buffer).finally(function () { return c.close(); });
  }
  var jobs = window.__SYNTH_READY ? [window.__SYNTH_READY] : [];
  /* 波表：压缩整表，或音频流配骨架。FLAC 无静音间隔，按源 PCM 整数回填。
     * {gz}                    整份 DLS deflate（--gz=dls）
     * {skel,aac,tab}          骨架 deflate + 一条 AAC 采样流（--dls=aac）：
       把 AAC 解回 PCM 后按下表写回骨架的原偏移，布局与压缩前完全一致，
       ptbl 的 cue / wsmp 循环点 / wlnk 索引都不用重算。 */
  if (A.dls && (A.dls.aac || A.dls.flac)) {
    jobs.push(Promise.all([un(A.dls.skel.gz), decodeSamples(A.dls.flac || A.dls.aac)]).then(async function (r) {
      var skel = r[0], ch = r[1].getChannelData(0), tab = A.dls.tab;
      if (r[1].sampleRate !== 22050 || !Number.isInteger(A.dls.pad) || A.dls.pad < 0) throw new Error('波表采样参数错误');
      var dv = new DataView(skel.buffer), pos = 0, i, j, n, off, v;
      // Edge 把正样本除以 32767，某些解码器正负统一除以 32768。
      // 对正样本比较两种还原方式的整数误差，负样本均按 32768。
      var positive = 32767;
      if (A.dls.flac) {
        var err = 0, count = 0;
        for (i = 0; i < ch.length && count < 4096; i++) {
          if (ch[i] <= 0) continue;
          count++;
          var x = ch[i]*32767, y = ch[i]*32768;
          err += Math.abs(x-Math.round(x)) - Math.abs(y-Math.round(y));
        }
        if (err > 0) positive = 32768;
      }
      for (i = 0; i < tab.length; i++) {
        off = tab[i][0]; n = tab[i][1];
        if (pos + n > ch.length || off < 0 || off + n * 2 > dv.byteLength) throw new Error('波表采样越界');
        for (j = 0; j < n; j++) {
          v = ch[pos + j];
          if (v > 1) v = 1; else if (v < -1) v = -1;
          var pcm = v < 0 ? v * 32768 : v * positive;
          dv.setInt16(off + j * 2, A.dls.flac ? Math.min(32767, Math.round(pcm)) : pcm, true);
        }
        pos += n + A.dls.pad;
      }
      if (A.dls.flac && window.crypto && crypto.subtle) {
        var digest = new Uint8Array(await crypto.subtle.digest('SHA-256', skel));
        if (toB64(digest) !== A.dls.sha256) throw new Error('FLAC 波表还原校验失败');
      }
      A.dls = skel.buffer;         // 直接给合成器 ArrayBuffer，省掉再转 base64
    }));
  } else if (A.dls && A.dls.gz) {
    jobs.push(un(A.dls.gz).then(function (u) { A.dls = toB64(u); }));
  }
  if (A.midi) {
    Object.keys(A.midi).forEach(function (k) {
      var v = A.midi[k];
      if (v && v.gz) jobs.push(un(v.gz).then(function (u) { A.midi[k] = toB64(u); }));
    });
  }
  var helpJobs = [];
  /* 说明档正文（--gz=help）：正文 deflate 过，截图 data URI 原样存在 A.help.imgs 里，
     解完把 @@n@@ 占位拼回去。图没重编码，只是不再跟着 base64 一起过 deflate。 */
  if (A.help && A.help.pages) {
    Object.keys(A.help.pages).forEach(function (k) {
      var v = A.help.pages[k];
      if (v && v.gz) {
        helpJobs.push(un(v.gz).then(function (u) {
          var t = new TextDecoder('utf-8').decode(u), im = (A.help.imgs || {})[k];
          if (im) t = t.replace(/@@(\d+)@@/g, function (m, i) { return im[i] == null ? m : im[i]; });
          A.help.pages[k] = t;
        }));
      }
    });
  }
  if (window.__SPESSA_PROC && window.__SPESSA_PROC.gz) {
    jobs.push(un(window.__SPESSA_PROC.gz).then(function (u) { window.__SPESSA_PROC = toB64(u); }));
  }
  if (window.__SYNTH_SRC && window.__SYNTH_SRC.gz) {
    jobs.push(un(window.__SYNTH_SRC.gz).then(function (u) {
      (0, eval)(new TextDecoder('utf-8').decode(u));      // 全局 eval：合成器就是 IIFE 挂 window
    }));
  }
  window.__HELP_READY = Promise.all(helpJobs);
  window.__HELP_READY.catch(function () {});  // 点击帮助时单独提示
  return Promise.all(jobs);
})();
window.__BOOT_READY.catch(function () {});
</script>"""


def data_uri(raw, mime):
    return 'data:%s;base64,%s' % (mime, base64.b64encode(raw).decode('ascii'))


IMG_URI_RE = re.compile(r'data:image/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+')


def split_img_uris(html):
    """把正文里的内联图 data URI 换成 @@n@@ 占位，返回 (文本, 原样 URIs)。
    --gz=help 用：截图单独存、不参与 deflate。"""
    found = []

    def rep(m):
        found.append(m.group(0))
        return '@@%d@@' % (len(found) - 1)

    return IMG_URI_RE.sub(rep, html), found


def png_uri(im):
    buf = io.BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return data_uri(buf.getvalue(), 'image/png')


def _tool(name, hint):
    p = shutil.which(name)
    if not p:
        raise SystemExit('%s 没装（PATH 里找不到 %s）。%s' % (hint, name, hint))
    return p


def avif_uri(im, q):
    """交给外部编码器转 AVIF（Pillow 没有内置 AVIF 编码）。临时文件走 work/_build_tmp。"""
    magick = _tool('magick', '--img=avif 需要 ImageMagick 7（magick 命令）')
    os.makedirs(TMP, exist_ok=True)
    src = os.path.join(TMP, 'enc_in.png')
    dst = os.path.join(TMP, 'enc_out.avif')
    im.save(src, 'PNG')
    subprocess.run([magick, src, '-quality', str(q), dst], check=True, capture_output=True)
    with open(dst, 'rb') as f:
        return data_uri(f.read(), 'image/avif')


def photo_uri(path, q=None):
    # 原始 JPEG 已经压缩过。正式无损档直接保留字节，不再次编码。
    if OPT['img'] == 'original' and not OPT['lossless']:
        with open(path, 'rb') as f:
            return data_uri(f.read(), 'image/jpeg')
    with Image.open(path) as im:
        return img_uri(im.convert('RGB'), 'photo', q)


def img_uri(im, kind='photo', q=None):
    """统一出口：kind='photo' 照片/背景，'flat' 要像素级的图集，'icon' 小图标（永远 PNG）。"""
    if OPT['lossless'] or OPT['img'] == 'original' or kind == 'icon':
        return png_uri(im)
    if OPT['img'] == 'avif':
        return avif_uri(im, OPT['img_q'])
    if kind == 'flat':
        return png_uri(im)
    return jpg_uri(im, q or OPT['jpg_q'])


def aac_uri(path):
    ff = _tool('ffmpeg', '--audio=aac 需要 ffmpeg')
    os.makedirs(TMP, exist_ok=True)
    dst = os.path.join(TMP, 'enc_out.m4a')
    subprocess.run([ff, '-y', '-loglevel', 'error', '-i', path,
                    '-c:a', 'aac', '-b:a', '%dk' % OPT['aac_kbps'],
                    '-ar', '22050', '-ac', '1', '-f', 'mp4', dst],
                   check=True, capture_output=True)
    with open(dst, 'rb') as f:
        return data_uri(f.read(), 'audio/mp4')


def audio_uri(path):
    if OPT['audio'] == 'aac':
        return aac_uri(path)
    with open(path, 'rb') as f:
        return data_uri(f.read(), 'audio/wav')


def deflate_b64(raw):
    """deflate-raw（-15 = 无 zlib 头尾），浏览器 DecompressionStream('deflate-raw') 直接吃。"""
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return base64.b64encode(c.compress(raw) + c.flush()).decode('ascii')


def favicon_links():
    """标签页图标 = 原版 Kawai.EXE 的 kawai.ico（资源里只有 32×32 一档）。

    ICO 原样转 PNG（无损）内嵌；16px 那档不另做（2026-12-11 用户定：只留 32），
    交给浏览器自己缩 —— 和当年 Win9x 拿 32 缩 16px 标题栏图标是一回事。
    """
    src = Image.open(os.path.join(IMG, 'kawai.ico')).convert('RGBA')
    return '<link rel="icon" type="image/png" sizes="32x32" href="%s">' % png_uri(src)


def jpg_uri(im, q=80):
    buf = io.BytesIO()
    im.convert('RGB').save(buf, 'JPEG', quality=q, optimize=True)
    return data_uri(buf.getvalue(), 'image/jpeg')


def build_tiles():
    sheet = Image.new('RGBA', (9 * TILE_W, 5 * TILE_H), (0, 0, 0, 0))
    for idx in range(42):
        r, c = divmod(idx, 9)
        color = Image.open(os.path.join(IMG, 'tiles', 'tile_%d_%d.png' % (r, c))).convert('RGB')
        mask = Image.open(os.path.join(IMG, 'tiles', 'silhouette_%d_%d.png' % (r, c))).convert('L')
        rgba = color.convert('RGBA')
        rgba.putalpha(mask.point(lambda v: 255 if v < 128 else 0))
        sheet.paste(rgba, (c * TILE_W, r * TILE_H))
    return sheet


def build_frames():
    # 色块 46x56：行 0 = 淡色（正常牌底），行 1 = 饱和色（选中 / 提示高亮）。
    # 反编译 0x480e30 的两套绘制只差一个源 y：正常取 500，高亮取 556，行距正是 56。
    sheet = Image.new('RGBA', (6 * 46, 2 * 56), (0, 0, 0, 0))
    for r in range(2):
        for c in range(6):
            p = os.path.join(IMG, 'tiles', 'frame_%d_%d.png' % (r, c))
            if os.path.exists(p):
                sheet.paste(Image.open(p).convert('RGBA'), (c * 46, r * 56))
    return sheet


def build_bg():
    """背景图一律按原始尺寸内嵌。

    原版用 BitBlt 1:1 贴图、从不缩放（StretchBlt 只有桩、无调用），而且锚点是
    背景区左上角 —— 所以这里既不能缩略、也不能居中补黑边，否则小图会被放大、
    大图会被缩小，观感与原版不一致。
    """
    out = {}
    for f in sorted(glob.glob(os.path.join(IMG, 'backgrounds', 'MAIN*.jpg'))):
        name = os.path.splitext(os.path.basename(f))[0]
        out[name] = photo_uri(f)
    return out


def build_sfx(sound_map):
    out = {}
    for key, num in sound_map.items():
        p = os.path.join(ROOT, 'extracted', 'wav', str(num) + '.wav')
        if os.path.exists(p):
            out[key] = audio_uri(p)
    return out


def build_music():
    """背景音乐素材：gm.dls 波表 + 17 首 MIDI（偶数 base64；--gz 时 deflate-raw 后再 base64）。

    波表用 Windows XP 自带的 gm.dls（Roland GS，235 个 preset / 495 个采样）。
    原版是 MCI 交给系统波表合成，这里换 SpessaSynth 在浏览器里做同样的事。

    默认按 17 首曲目裁出子集（tools/gm_subset.py）：3 360 KB → 1 580 KB，
    少掉的是这 17 首永远不会请求的音色/采样，采样数据逐字节不动。
    --full-dls 时不裁，保留整份 gm.dls（排查用）。
    """
    dls_path = os.path.join(ROOT, 'gm.dls')
    dls = None
    info = None
    if os.path.exists(dls_path):
        raw = open(dls_path, 'rb').read()
        if not OPT['full_dls']:
            midis = sorted(glob.glob(os.path.join(ROOT, 'extracted', 'midi', '*.mid')))
            raw, info = gm_subset.build_subset(raw, midis)
        if OPT['dls'] == 'aac':
            # 采样数据搬进一条 AAC 流，骨架（data 清零、布局不动）deflate 后只剩 35 KB；
            # 运行时由加载器解码回 PCM 写回原偏移，见 tools/dls_aac.py
            packed = dls_aac.pack(raw, OPT['dls_kbps'], tmpdir=TMP, enc=OPT['dls_enc'],
                                  he=OPT['dls_he'], vbr=OPT['dls_vbr'])
            if packed:
                skel, pcm, table, aac, aac_info = packed
                if info:
                    info = dict(info)
                dls = {
                    'skel': {'gz': deflate_b64(skel)},
                    'aac': base64.b64encode(aac).decode('ascii'),
                    'tab': table, 'pad': dls_aac.TAIL_PAD,
                }
                info = dict(info or {}, aac=aac_info)
            else:
                dls = {'gz': deflate_b64(raw)}
        else:
            if packed_release():
                skel, table, stream = dls_aac.pack_flac(raw)
                dls = {'skel': {'gz': deflate_b64(skel)}, 'tab': table, 'pad': 0,
                       'flac': base64.b64encode(stream).decode('ascii'),
                       'sha256': base64.b64encode(hashlib.sha256(raw).digest()).decode('ascii')}
            else:
                dls = {'gz': deflate_b64(raw)} if 'dls' in OPT['gz'] else base64.b64encode(raw).decode('ascii')
    midi = {}
    for f in sorted(glob.glob(os.path.join(ROOT, 'extracted', 'midi', '*.mid'))):
        name = os.path.splitext(os.path.basename(f))[0]
        raw = open(f, 'rb').read()
        midi[name] = {'gz': deflate_b64(raw)} if 'midi' in OPT['gz'] else base64.b64encode(raw).decode('ascii')
    return dls, midi, info



def run_packer(html, *args, packer='web_pack.cjs'):
    # 二进制管道避免 Windows 文本模式重写 UTF-8 或 CRLF。输入输出均在内存中。
    env = os.environ.copy()
    if TMP and os.path.isdir(TMP):
        env['TMP'] = env['TEMP'] = TMP
    cmd = ['node', os.path.join(ROOT, 'tools', packer), *args]
    return subprocess.run(cmd, input=html.encode('utf8'), env=env,
                          stdout=subprocess.PIPE, check=True).stdout.decode('utf8')


def synth_sources(compact, lossless):
    # 合成器与 worklet 处理器（vendor 下有原始文件，构建时内联）
    lib_path = os.path.join(ROOT, 'web', 'src', 'vendor', 'spessasynth.min.js')
    proc_path = os.path.join(ROOT, 'web', 'src', 'vendor', 'spessasynth_processor.min.js')
    synth_lib = open(lib_path, encoding='utf-8').read() if os.path.exists(lib_path) else ''
    proc_b64 = ''
    if os.path.exists(proc_path) and not lossless:
        proc_b64 = base64.b64encode(open(proc_path, 'rb').read()).decode('ascii')
    if (compact or 'lib' in OPT['gz']) and synth_lib:
        synth_lib = 'window.__SYNTH_SRC = {"gz": "%s"};' % deflate_b64(synth_lib.encode('utf-8'))
    if (compact or 'proc' in OPT['gz']) and proc_b64:
        proc_b64 = {'gz': deflate_b64(base64.b64decode(proc_b64))}
    return synth_lib, proc_b64


def render_page(assets, edition, lossless=False, assets_raw=None):
    compact = packed_release() and not lossless
    tpl = open(os.path.join(ROOT, 'web', 'src', 'index.html'), encoding='utf-8').read()
    core = open(os.path.join(ROOT, 'web', 'src', 'core.js'), encoding='utf-8').read()
    ui = open(os.path.join(ROOT, 'web', 'src', 'ui.js'), encoding='utf-8').read()
    music = open(os.path.join(ROOT, 'web', 'src', 'music.js'), encoding='utf-8').read()
    css98 = open(os.path.join(ROOT, 'web', 'src', '98.css'), encoding='utf-8').read()
    synth_lib, proc_b64 = synth_sources(compact, lossless)

    tags = ('ASSETS', 'FAVICON', 'CSS98', 'EDITION', 'SYNTH_LIB', 'SPESSA_PROC', 'LZ_SCRIPT', 'CORE', 'MUSIC', 'UI')
    for key in tags:
        if tpl.count('__' + key + '__') != 1:
            raise ValueError('模板标记缺失或重复 ' + key)
    if not lossless:
        for key in ('tiles', 'frames', 'title', 'pause', 'ico', 'dlgWarn', 'hud', 'hudMeta', 'helpdiag', 'splash', 'dls'):
            if not assets.get(key):
                raise ValueError('缺少素材 ' + key)
        if (not synth_lib or not proc_b64 or len(assets['help']['pages']) != 12
                or not all(assets['bg'].get('MAIN%d_s%d' % (pack, i)) for pack in (0, 1) for i in range(11))
                or not all(assets['midi'].get(str(i)) for i in range(101, 118))
                or not all(assets['sfx'].get(k) for k in 'shuffle select match cancel error clear win over hint pause ev_big ev_ok ev_mid ev_bad ding'.split())):
            raise ValueError('背景、说明档、音效、MIDI 或合成器不完整')
    html = (tpl.replace('__ASSETS__', assets_raw or json.dumps(assets, ensure_ascii=False))
               .replace('__FAVICON__', favicon_links())
               .replace('__CSS98__', css98)
               .replace('__EDITION__', json.dumps(edition))
               .replace('__SYNTH_LIB__', synth_lib)
               .replace('__SPESSA_PROC__', json.dumps(proc_b64))
               .replace('__LZ_SCRIPT__', LZ_LOADER if (compact or OPT['gz'] or OPT['dls'] == 'aac') else '')
               .replace('__CORE__', core)
               .replace('__MUSIC__', music)
               .replace('__UI__', ui))
    if any('__' + key + '__' in html for key in tags):
        raise ValueError('页面仍有未替换标记')
    if (not core or not music or not ui or 'window.__EDITION = ' + json.dumps(edition) + ';' not in html
            or html.count('<script>') != html.count('</script>') or 'requestAnimationFrame(frame)' not in ui):
        raise ValueError('页面启动脚本不完整')
    if compact:
        html = run_packer(html)
    return html, proc_b64


def enhanced_assets(tiles, sfx):
    # 40×50 原格中的透明边距不适合正方形触摸目标，按图案中心取 36×36。
    atlas = Image.new('RGBA', (9 * 36, 5 * 36))
    for i in range(42):
        row, col = divmod(i, 9)
        x, y = col * TILE_W, row * TILE_H
        tile = tiles.crop((x, y, x + TILE_W, y + TILE_H))
        art = tile.crop(tile.getbbox())
        if max(art.size) > 36:
            raise ValueError('牌面超出图集格子')
        atlas.paste(art, (col * 36 + (36-art.width)//2, row * 36 + (36-art.height)//2))
    dls, midi, _ = build_music()
    if not dls or len(midi) != 17 or len(sfx) != 13 or 'pause' in sfx:
        raise ValueError('现代重制版音乐或音效不完整')
    ui = os.path.join(IMG, 'ui')
    hud = os.path.join(ROOT, 'extracted', 'web', 'hud_atlas')
    with open(hud + '.json', encoding='utf8') as f:
        meta = json.load(f)
    assets = dict(tiles=img_uri(atlas, 'flat'), frames=png_uri(build_frames()),
                  hud=png_uri(Image.open(hud + '.png')), hudMeta=meta, bg=build_bg(),
                  title=photo_uri(os.path.join(ui, 'title_screen.jpg'), 85),
                  credit=png_uri(Image.open(os.path.join(ui, 'title_cps_line.png'))),
                  sfx=sfx, dls=dls, midi=midi)
    if not all('MAIN%d_s%d' % (p, i) in assets['bg'] for p in (0, 1) for i in range(11)):
        raise ValueError('现代重制版关卡背景不完整')
    return assets


def build_enhanced(out_path, tiles, sfx):
    src = os.path.join(ROOT, 'web', 'src')
    def read(name):
        with open(os.path.join(src, name), encoding='utf8') as f:
            return f.read()

    assets = enhanced_assets(tiles, sfx)
    android = OPT['android8']
    assets['musicProfile'] = 'android8' if android else ('aac' if OPT['dls'] == 'aac' else 'standard')
    compact = packed_release()
    lib, proc = ('', None) if android else synth_sources(compact, False)
    tags = dict(FAVICON=favicon_links(), STYLE=read('enhanced/style.css'),
                SYNTH_LIB=lib, SPESSA_PROC=json.dumps(proc), ASSETS=json.dumps(assets),
                EDITION='"enhanced"', CORE=read('core.js'),
                LZ_SCRIPT=LZ_LOADER if compact or OPT['gz'] or OPT['dls'] == 'aac' else '',
                MUSIC='__ANDROID_MUSIC__' if android else read('enhanced/music.js'),
                RULES=read('enhanced/board.js') + '\n' + read('enhanced/round.js'),
                UI='\n'.join(read('enhanced/' + name) for name in ('view.js', 'player.js', 'ui.js')))
    html = read('enhanced/index.html')
    for name, value in tags.items():
        tag = '__' + name + '__'
        if html.count(tag) != 1:
            raise ValueError('现代重制版模板标记缺失或重复 ' + tag)
        html = html.replace(tag, value)
    if android:
        html = run_packer(html, packer='pack_android.cjs')
    elif compact:
        html = run_packer(html)
    publish(out_path, html)
    print('输出 %s  %.0f KB  [现代重制版]' % (out_path, len(html.encode('utf8'))/1024))


def publish(out_path, html):
    # 临时文件与目标同卷，模板、统计或写盘出错均不会先截断已有页面。
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    f = tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=os.path.dirname(out_path), delete=False)
    try:
        with f:
            f.write(html)
        os.replace(f.name, out_path)
    finally:
        if os.path.exists(f.name):
            os.unlink(f.name)


def release():
    """在独立目录校验各版的模板和素材，失败不覆盖正式目录。"""
    global OPT, TMP
    defaults = OPT.copy()
    encoder = chm_help.IMAGE_ENCODER
    with tempfile.TemporaryDirectory(prefix='llk-release-', dir=os.path.join(ROOT, 'work')) as staging:
        try:
            tiers = [[], ['--min']]
            profiles = [['--edition=' + edition] + tier for edition in EDITIONS for tier in tiers]
            files = []
            for args in profiles:
                OPT = defaults.copy()
                chm_help.IMAGE_ENCODER = encoder
                parse_args(args)
                name = out_name()
                with tempfile.TemporaryDirectory(dir=staging) as TMP:
                    build(staging)
                files.append(name)
            subprocess.run(['node', os.path.join(ROOT, 'work', 'check_built.js'), staging], check=True)
            for name in files:
                os.replace(os.path.join(staging, name), os.path.join(ROOT, 'web', name))
        finally:
            OPT = defaults
            chm_help.IMAGE_ENCODER = encoder
            TMP = None


def main():
    global TMP
    if sys.argv[1:] == ['--release']:
        return release()
    parse_args(sys.argv[1:])
    with tempfile.TemporaryDirectory(prefix='llk-', dir=os.path.join(ROOT, 'work')) as TMP:
        build()


def game_sfx():
    sound_map = {
        # 编号依据反编译的播放点（见文档 3.8.7）：
        # 202 选中 / 201 取消·类型不同 / 203 消除 / 204 同型不通
        # 402 重新洗牌（0x485a30 一进来就播，随后扣 1 点生命）—— 开局是没有声音的
        # 301 过关 / 300 破关 / 401 结束 / 400 提示
        # 500 暂停·取消暂停（0x4875ea / 0x4876f8，两个方向都播）
        # 210 特殊事件大奖 / 209 普通奖 / 208 倒扣提示·生命 / 207 这四档的默认值
        # （普獎1000、提示+1、安慰獎、倒扣時間四档不覆写 id，保持 0x4a130e 预置的 207）
        'shuffle': 402, 'select': 202, 'match': 203,
        'cancel': 201, 'error': 204,
        'clear': 301, 'win': 300, 'over': 401, 'hint': 400,
        'pause': 500,
        'ev_big': 210, 'ev_ok': 209, 'ev_mid': 207, 'ev_bad': 208
    }
    if OPT['edition'] == 'enhanced' and not OPT['lossless']:
        del sound_map['pause']
    return build_sfx(sound_map)


def build(out_dir=None):
    lossless = OPT['lossless']
    edition = OPT['edition']
    if lossless:                       # 比对用构建不引入任何有损/压缩，强制作废这四组开关
        OPT['img'] = 'jpeg'
        OPT['audio'] = 'wav'
        OPT['dls'] = 'pcm'
        OPT['gz'] = set()
    out_path = os.path.join(out_dir or os.path.join(ROOT, 'web'), out_name())
    # 先确定原有发布名，再对两个档位共用无损的传输压缩。
    if packed_release():
        OPT['gz'] = set(GZ_PARTS)

    tiles = build_tiles()
    sfx = game_sfx()
    if edition == 'enhanced' and not lossless:
        return build_enhanced(out_path, tiles, sfx)
    frames = build_frames()
    bg = build_bg()
    # 模态框外被点时的「警告声」不是游戏自己的音效：Win9x 的 MessageBox 响的是系统
    # ding.wav（MessageBeep → SystemAsterisk）。这里内嵌 **Windows 98 的 DING.wav 原件**
    # （%WINDIR%\MEDIA\DING.WAV，22.05 kHz / 16 bit / 立体声，80 856 B，0.92 s，
    #  峰值仅 19%，所以播放时不再压低音量），保证那一声「叮」和当年的系统一模一样
    ding = os.path.join(ROOT, 'web', 'src', 'audio', 'ding.wav')
    if os.path.exists(ding):
        sfx['ding'] = audio_uri(ding)
    def screen(key):
        path = os.path.join(IMG, 'ui', key + '_screen.jpg')
        if key in OPT['img_keep']:
            return png_uri(Image.open(path))
        return photo_uri(path, 85)
    # 标题页底部那行 CHEN PROGRAM STUDY 的叠加层（黑底抠成透明，见 tools/make_title_line.py）
    cps = Image.open(os.path.join(IMG, 'ui', 'title_cps_line.png')).convert('RGBA')
    ico = Image.open(os.path.join(IMG, 'kawai.ico')).convert('RGBA')
    # 32×32 的 8 位图标和单色 AND 掩码分别缩放。每块取右下角的颜色，
    # 四点全透明时才透出标题栏。对比.png 中未激活窗口的 256 点均吻合。
    mask = ico.getchannel('A').resize((16, 16), Image.Resampling.BOX)
    ico = ico.convert('RGB').resize((16, 16), Image.Resampling.NEAREST)
    ico.putalpha(mask.point(lambda value: 255 if value else 0))
    # 消息框的感叹号图标：Win98 原版 msg_warning（32×32，256 色，自带透明）
    # 原版所有 rtcMsgBox 都用 vbExclamation（0x30），所以只需要这一张
    dlg_warn = Image.open(os.path.join(ROOT, 'web', 'src', 'icons', 'msg_warning.png')).convert('RGBA')
    # 「游戏图片说明」的原版素材：GIF 资源 0x23ED1，640×376（单帧）；--img=avif 时重编码，
    # 否则原字节内嵌 —— 对话框客户区整张就是它
    help_diag_im = Image.open(os.path.join(IMG, 'ui', 'help_diagram.gif'))
    # 「作者」的原版素材：开屏图 GIF，370×360（单帧）—— 同样处理
    splash_im = Image.open(os.path.join(IMG, 'ui', 'splash_cps.gif'))

    def enc(key, im, kind, q=80):
        # --img-keep 里的键永远走无损 PNG（默认保留 ico / dlgWarn，它们太小、无损更划算）
        if key in OPT['img_keep']:
            return png_uri(im)
        return img_uri(im, kind, q)

    def raw_or_avif(key, path, im):
        # 原版就是 GIF 的素材：不开 AVIF 时保持原始字节，开了才重编码
        if OPT['img'] == 'avif' and key not in OPT['img_keep']:
            return img_uri(im, 'flat')
        return data_uri(open(path, 'rb').read(), 'image/gif')


    assets = {
        'tiles': enc('tiles', tiles, 'flat'), 'frames': enc('frames', frames, 'flat'),
        'bg': bg, 'sfx': sfx,
        'title': screen('title'), 'pause': screen('pause'),
        'cpsline': enc('cpsline', cps, 'flat'),
        'ico': png_uri(ico),
        'dlgWarn': png_uri(dlg_warn),
        'helpdiag': raw_or_avif('helpdiag', os.path.join(IMG, 'ui', 'help_diagram.gif'), help_diag_im),
        'splash': raw_or_avif('splash', os.path.join(IMG, 'ui', 'splash_cps.gif'), splash_im),
        'hud': enc('hud', Image.open(os.path.join(ROOT, 'extracted', 'web', 'hud_atlas.png')), 'flat'),
        'hudMeta': json.load(open(os.path.join(ROOT, 'extracted', 'web', 'hud_atlas.json'), encoding='utf-8'))
    }
    # 「关于 → 游戏文字说明」的原版说明档：KAWAI30.CHM 在构建期整份转成数据（Big5 转 UTF-8、
    # 图片内联、目录取自 .hhc）。运行时由 ui.js 另开一个 Win98 版式的帮助窗口渲染。
    if OPT['img'] == 'avif' and 'help' not in OPT['img_keep']:
        chm_help.IMAGE_ENCODER = lambda p: img_uri(Image.open(p), 'flat')
    help_doc = chm_help.build_help()
    if help_doc:
        if 'help' in OPT['gz']:
            # 只压正文文本：先把内联截图的 data URI 摘出来单独存（一个字节都不动），
            # 正文里换成 @@n@@ 占位，加载器解完再拼回去。
            # 截图占 82%，base64 文本 deflate 完再 base64 回来等于没压，所以必须拆开。
            imgs = {}
            for k, v in help_doc['pages'].items():
                text, found = split_img_uris(v)
                if found:
                    imgs[k] = found
                help_doc['pages'][k] = {'gz': deflate_b64(text.encode('utf-8'))}
            if imgs:
                help_doc['imgs'] = imgs
        assets['help'] = help_doc
    dls_info = None
    if not lossless:
        dls, midi, dls_info = build_music()
        if dls:
            assets['dls'] = dls
        if midi:
            assets['midi'] = midi

    html, proc_b64 = render_page(assets, edition, lossless)
    kb = len(html.replace('\n', os.linesep).encode('utf8')) / 1024
    print('输出 %s  %.0f KB  [%s]%s' % (out_path, kb, EDITIONS[edition],
                                      '  [无损素材，仅比对用]' if lossless else ''))
    print('  背景 %d 张  音效 %d 个  图片=%s%s  音频=%s%s%s' % (
        len(bg), len(sfx), OPT['img'], ('(q%d)' % OPT['img_q']) if OPT['img'] == 'avif' else '',
        OPT['audio'], ('(%dk)' % OPT['aac_kbps']) if OPT['audio'] == 'aac' else '',
        '  压缩=%s' % ','.join(sorted(OPT['gz'])) if OPT['gz'] else ''))
    if help_doc:
        print('  说明档 %d 页（%s）' % (len(help_doc['pages']), help_doc['title']))
    if not lossless:
        if dls_info and 'presets' in dls_info:
            dls_note = '子集 %d/%d preset、%d/%d sample，原始 %d KB' % (
                dls_info['presets'], dls_info.get('total_presets', 0),
                dls_info['samples'], dls_info.get('total_samples', 0),
                dls_info.get('in_bytes', 0) / 1024)
        else:
            dls_note = '整份 gm.dls（--full-dls）'
        dls_kb = len(assets.get('dls', '')) / 1024 if isinstance(assets.get('dls'), str) else \
            len(json.dumps(assets.get('dls', ''))) / 1024
        midi_kb = sum(len(v if isinstance(v, str) else json.dumps(v))
                      for v in assets.get('midi', {}).values()) / 1024
        proc_kb = len(proc_b64) / 1024 if isinstance(proc_b64, str) else len(json.dumps(proc_b64)) / 1024
        if packed_release():
            print('  发布打包：合成器去重、13 位编码；波表 %s' % ('AAC' if OPT['dls'] == 'aac' else 'FLAC'))
        print('  打包前：波表 %d KB（%s）  MIDI %d 首（%d KB）  worklet %d KB'
              % (dls_kb, dls_note, len(assets.get('midi', {})), midi_kb, proc_kb))

    publish(out_path, html)


if __name__ == '__main__':
    main()
