"""把原版说明档 KAWAI30.CHM 转成网页版说明档数据（构建期一次性转换）。

源：`extracted/chm/` —— 7-Zip 解开 `KAWAI30.CHM` 的原件（Big5 繁体，13 页 + 5 张截图）。
产物：dict，直接塞进 `build_web.py` 的 `assets['help']`，运行时由 ui.js 的说明档窗口渲染。

页面按「原样」处理，只动四件事：
1. **Big5 → UTF-8**：页面自己写的是 `charset=big5`，内联进单文件后浏览器一律按 UTF-8 读，
   所以这里解成 str、重新声明 utf-8。
2. 丢掉 `<LINK href="../../70704_Setup.css">`：CHM 里没有这个文件（路径还往上跳了两级），
   当年 hh.exe 也加载不到，属于作者站点模板的残留。
3. **站内链接**改成 postMessage 通知宿主窗口换页（页面跑在 srcdoc iframe 里，不靠 iframe 内跳转）；
   指向 zip / cab 的下载链接退化成纯文字（这些文件没随游戏装，原版点了也是「找不到文件」）；
   外站链接保留，新标签页打开。
4. **图片内联**成 data URI（5 张 JPEG 原字节，不转码不缩放，与原说明档一致）。

目录取自 `Kawai30.hhc`（Sitemap 文本格式，不是二进制 #TOCIDX），层级原样保留。
"""

import base64
import html as htmllib
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHM_DIR = os.path.join(ROOT, 'extracted', 'chm')
IMG_DIR = os.path.join(ROOT, 'extracted', 'images', 'help')

SRC_ENCODING = 'big5'

# 构建期可替换的图片编码器：默认原字节内嵌（JPEG/PNG），`--img=avif` 时由 build_web.py
# 塞一个「解码后重编 AVIF」的函数进来。签名 (path) -> data URI 或 None。
IMAGE_ENCODER = None


def read_text(path):
    with open(path, 'rb') as f:
        return f.read().decode(SRC_ENCODING, 'replace')


def esc(s):
    return htmllib.escape(s, quote=True)


def img_uri(name):
    p = os.path.join(IMG_DIR, name)
    if not os.path.exists(p):
        p = os.path.join(CHM_DIR, name)
    if not os.path.exists(p):
        return None
    if IMAGE_ENCODER is not None:
        uri = IMAGE_ENCODER(p)
        if uri:
            return uri
    with open(p, 'rb') as f:
        raw = f.read()
    mime = 'image/jpeg' if name.lower().endswith(('.jpg', '.jpeg')) else 'image/png'
    return 'data:%s;base64,%s' % (mime, base64.b64encode(raw).decode('ascii'))


# ---------- 目录（.hhc） ----------

TOKEN = re.compile(r'<UL\b[^>]*>|</UL\s*>|<OBJECT\b[^>]*>(.*?)</OBJECT\s*>', re.I | re.S)
PARAM = re.compile(r'<param\s+name\s*=\s*"([^"]*)"\s+value\s*=\s*"([^"]*)"', re.I)


def parse_hhc(text):
    """把 Sitemap 格式的 .hhc 转成 [{n: 名称, l: 本地页, c: [子项]}]。"""
    root = []
    stack = [root]
    for m in TOKEN.finditer(text):
        tok = m.group(0)
        low = tok.lower()
        if low.startswith('<ul'):
            stack.append([])
        elif low.startswith('</ul'):
            kids = stack.pop()
            if len(stack) == 1:          # 最外层 <UL>：子项就是根目录
                root.extend(kids)
            elif kids:                   # 子层 <UL>：挂到刚结束的那个目录项上
                stack[-1][-1]['c'] = kids
        else:
            params = {k.lower(): htmllib.unescape(v) for k, v in PARAM.findall(m.group(1))}
            # 文件开头那个 <OBJECT type="text/site properties"> 只放窗口外观参数（FrameName /
            # Foreground / Font…），没有 Name，不是目录项 —— 跳过它，否则整棵目录会挂到一个空节点下
            if 'name' not in params:
                continue
            node = {'n': params['name'].strip()}
            local = params.get('local', '').strip()
            if local:
                node['l'] = local
            stack[-1].append(node)
    return root


# ---------- 页面 ----------

# Win98 滚动条：默认的窄条太现代。轨道是 2px 灰白棋盘格，滑块与两端按钮都是四层浮雕边，
# 箭头用内联 SVG 三角（滚动条伪元素没有 ::before，只能用背景图）
ARROW = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='%d' height='%d'><path d='%s' fill='%%23000'/></svg>\")"
SCROLLBAR_CSS = """
  ::-webkit-scrollbar { width: 16px; height: 16px; }
  ::-webkit-scrollbar-track {
    background: repeating-conic-gradient(#c0c0c0 0 25%%, #fff 0 50%%) 0 0 / 2px 2px;
  }
  ::-webkit-scrollbar-thumb {
    background: #c0c0c0;
    box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff,
                inset -2px -2px #808080, inset 2px 2px #dfdfdf;
  }
  ::-webkit-scrollbar-corner { background: #c0c0c0; }
  ::-webkit-scrollbar-button:single-button {
    display: block; width: 16px; height: 16px; background-color: #c0c0c0;
    box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff,
                inset -2px -2px #808080, inset 2px 2px #dfdfdf;
    background-repeat: no-repeat; background-position: center;
  }
  ::-webkit-scrollbar-button:single-button:vertical:decrement {
    background-image: %s;
  }
  ::-webkit-scrollbar-button:single-button:vertical:increment {
    background-image: %s;
  }
  ::-webkit-scrollbar-button:single-button:horizontal:decrement {
    background-image: %s;
  }
  ::-webkit-scrollbar-button:single-button:horizontal:increment {
    background-image: %s;
  }
""" % (
    ARROW % (7, 4, 'M0 4L3.5 0L7 4Z'),
    ARROW % (7, 4, 'M0 0L3.5 4L7 0Z'),
    ARROW % (4, 7, 'M4 0L0 3.5L4 7Z'),
    ARROW % (4, 7, 'M0 0L4 3.5L0 7Z'),
)

PAGE_CSS = """
  html { font-family: "MingLiU", "\\65B0\\7D30\\660E\\9AD4", "PMingLiU", "SimSun", "\\5B8B\\4F53", serif; }
  /* 页面原本按作者 800px 的窗口写死 width="80%"；说明档窗口的正文栏窄一些，
     80% 会把截图压到读不清。这里让带 width 的表格吃满正文栏，图再按 max-width 等比缩 */
  table[width] { width: 100% !important; }
  img { max-width: 100%; height: auto; }
  span.dead { color: #555; }
"""

ANCHOR = re.compile(r'<a\b([^>]*)>(.*?)</a\s*>', re.I | re.S)
IMG = re.compile(r'<img\b([^>]*)>', re.I)


def fix_anchor(m):
    attrs, text = m.group(1), m.group(2)
    hm = re.search(r'href\s*=\s*"([^"]*)"', attrs, re.I)
    if not hm:
        return m.group(0)
    href = hm.group(1).strip()
    rest = re.sub(r'href\s*=\s*"[^"]*"', '', attrs, flags=re.I)
    rest = re.sub(r'target\s*=\s*"[^"]*"', '', rest, flags=re.I)
    if re.match(r'^https?://', href, re.I):
        return '<a href="%s" target="_blank" rel="noreferrer"%s>%s</a>' % (esc(href), rest, text)
    if href.lower().endswith(('.htm', '.html')):
        # 站内换页：iframe 只负责显示，翻页交给宿主窗口（避免在 srcdoc 里跳到不存在的文件）
        return ('<a href="#" data-chm="%s" '
                'onclick="parent.postMessage(\'chm|%s\',\'*\');return false"%s>%s</a>'
                % (esc(href), esc(href), rest, text))
    return '<span class="dead" title="%s">%s</span>' % (
        esc('原說明檔指向 %s，該檔案未隨遊戲安裝' % href), text)


def fix_img(m):
    attrs = m.group(1)
    sm = re.search(r'src\s*=\s*"([^"]*)"', attrs, re.I)
    if not sm:
        return m.group(0)
    uri = img_uri(os.path.basename(sm.group(1)))
    if not uri:
        return m.group(0)
    attrs = re.sub(r'src\s*=\s*"[^"]*"', 'src="%s"' % uri, attrs, flags=re.I)
    return '<img%s>' % attrs


def build_page(name):
    raw = read_text(os.path.join(CHM_DIR, name))
    tm = re.search(r'<title>(.*?)</title>', raw, re.I | re.S)
    title = htmllib.unescape(tm.group(1)).strip() if tm else name
    styles = ''.join(re.findall(r'<style[^>]*>(.*?)</style>', raw, re.I | re.S))
    bm = re.search(r'<body([^>]*)>', raw, re.I)
    body_attrs = bm.group(1) if bm else ''
    inner = re.search(r'<body[^>]*>(.*)</body>', raw, re.I | re.S)
    inner = inner.group(1) if inner else raw
    # 去掉 <link>/<script>：前者指向 CHM 里不存在的作者站点样式表，后者这个说明档里本来就没有
    inner = re.sub(r'<link\b[^>]*>', '', inner, flags=re.I)
    inner = re.sub(r'<script\b.*?</script\s*>', '', inner, flags=re.I | re.S)
    inner = ANCHOR.sub(fix_anchor, inner)
    inner = IMG.sub(fix_img, inner)
    return ('<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n'
            '<title>%s</title>\n<style>%s%s\n%s</style>\n</head>\n<body%s>%s</body>\n</html>'
            % (esc(title), SCROLLBAR_CSS, PAGE_CSS, styles, body_attrs, inner))


# ---------- 出口 ----------

def walk_pages(toc):
    seen = []

    def rec(nodes):
        for n in nodes:
            if n.get('l') and n['l'] not in seen:
                seen.append(n['l'])
            if n.get('c'):
                rec(n['c'])
    rec(toc)
    return seen


def build_help():
    hhc_path = os.path.join(CHM_DIR, 'Kawai30.hhc')
    if not os.path.exists(hhc_path):
        return None
    toc = parse_hhc(read_text(hhc_path))
    pages = {}
    for name in walk_pages(toc):
        p = os.path.join(CHM_DIR, name)
        if os.path.exists(p):
            pages[name] = build_page(name)
    if not pages:
        return None
    title = toc[0]['n'] if toc and toc[0].get('n') else 'KAWAI30 說明檔'
    return {
        'title': title,
        'start': toc[0].get('l') or sorted(pages)[0],
        'toc': toc,
        'pages': pages,
    }


if __name__ == '__main__':
    d = build_help()
    if not d:
        raise SystemExit('没找到 extracted/chm/Kawai30.hhc')
    print('标题：%s' % d['title'])
    print('页面：%d 页' % len(d['pages']))
    total = sum(len(v) for v in d['pages'].values())
    print('页面数据：%d KB' % (total / 1024))
