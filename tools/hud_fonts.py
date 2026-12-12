"""从 options_panel.jpg 切出原版位图字模，生成 HUD 图集。

原版 HUD 的文字/数字/关卡名/时间条不是系统字体，而是程序画的位图字。
options_panel.jpg 是作者留下的字模样张，尺寸与游戏内完全一致：
  Class 宽 57（截图 x1..57）、Hint 宽 52（截图 140..181）—— 1:1 对得上。

切出的元素（裁切框已按反编译得到的 BitBlt 源矩形校正，见每行末尾地址）：
  digits  0-9 与冒号        (y0..24 单元)              0x47f9da 起 src(·,0,15,25)
  life    生命图标（蓝星）   (0,25)-(19,54)             0x480?  src(0,25,20,30)
  labels  Class Lv Hint     (y62..91)                  0x47f569 src(0,62,60,30)
          Lv (68,62,35,30)   Hint (153,62,57,30)       0x47f846 / 0x47fe2a
  diff    Easy Normal Hard（斜体行 y94..123，节距 50） 0x47f780 src(i*50,94,52,30)
  levels  11 个关卡名        (y126 起，行距 29)
  bar     时间条渐变         (20,24)-(319,39)  300x16

输出 extracted/web/hud_atlas.png + hud_atlas.json（记录每块坐标）。
"""
import json
import os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'extracted', 'images', 'ui', 'options_panel.jpg')
OUT = os.path.join(ROOT, 'extracted', 'web')

im = Image.open(SRC).convert('RGB')
px = im.load()
W, H = im.size

# 亮度保留下限：只丢纯黑/接近纯黑的 JPEG 噪声（见 cut 的说明，别调低）
MIN_A = 40


def cut(x0, y0, x1, y1, trim=True):
    """裁切并按亮度转 alpha（样张是黑底亮字）。
    trim=True 时再紧贴内容裁一次，并返回内容相对裁切原点的偏移，
    供贴图时按「内容左上角」精确定位。

    MIN_A：低于它的亮度当背景丢掉。

    试过把阈值放到 2，想连原版 HUD 文字外那圈暗晕一起带出来（基准图实测
    Class 周围有 991 个亮度 1~40 的像素）。结果更差：Class 区域的像素差
    478 → 642。原因是样张那圈晕经过 JPEG 压缩后比游戏里实际渲染的更宽更亮，
    照搬过来只是把误差换了个位置。所以维持 40，这圈暗晕记为已知不可消除差异。"""
    w = x1 - x0 + 1
    h = y1 - y0 + 1
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    o = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x0 + x, y0 + y]
            a = max(r, g, b)
            if a < MIN_A:
                continue
            # 边缘半透明像素做一次去黑处理，避免贴上去有黑晕
            if a < 235:
                k = a / 255.0
                r = int(min(255, r / k))
                g = int(min(255, g / k))
                b = int(min(255, b / k))
            o[x, y] = (r, g, b, a)
    if trim:
        bb = out.getbbox()
        if bb:
            return out.crop(bb), bb[0], bb[1]
    return out, 0, 0


# ---- 各元素的裁切框（反编译得到的 BitBlt 源矩形；注释里是调用点地址） ----
DIGITS = [
    ('0', 3, 12), ('1', 18, 24), ('2', 33, 41), ('3', 48, 57), ('4', 62, 72),
    ('5', 78, 87), ('6', 93, 102), ('7', 108, 115), ('8', 123, 132), ('9', 138, 147),
    (':', 153, 156),
]
LEVEL_W = [71, 46, 45, 95, 95, 95, 95, 94, 95, 94, 94]   # 各关卡名实测宽度（左对齐 x=3 起）
# 标签行：原版在 y=62..91 这一行取 30 高的单元格
LABELS = [
    ('Class', 0, 59), ('Lv', 68, 102), ('Life', 103, 152), ('Hint', 153, 209),
]
# 难度名：真正的斜体行在 y=94，按各词实际墨迹范围裁（palette 上三个词不等宽，
# 原版按 50 节距开窗会裁掉 Normal 的尾巴，所以这里按词包围盒取全）。
# 三个框都**按原版 HUD 里的实际墨迹宽度**定，不吃样张的 JPEG 晕边：
#   Easy 2..45(44) / Normal 52..124(73) / Hard 128..178(51)
# 对照 run/orig_clientarea_{easy,normal,hard}.png 实测的墨迹宽度 44/73/51；
# 样张是 BMP 转 JPG 的，词尾会多出 1~2 列振铃像素，照裁会让词比原版宽、还多一道 1px 竖线
# （126 那列是 Normal 末字 'l' 的拖尾，127 全空，128 才起 'H'）
DIFFS = [
    ('Easy', 2, 45), ('Normal', 52, 124), ('Hard', 128, 178),
]
LEVEL_Y0 = 126
LEVEL_STEP = 29
LEVEL_NAMES = ['不變化', '向下', '向左', '上下分離', '左右分離', '上下集中',
               '左右集中', '上左下右', '左下右上', '向外擴散', '向內集中']

pieces = []   # (name, image, ox, oy)


def add(name, res):
    img, ox, oy = res
    pieces.append((name, img, ox, oy))


# 数字与冒号：原版单元格是 y=0..24，但 22..24 行是字下面的暗红衬边，
# 切进来会像"数字带红边"，所以只取墨迹的 y=3..21
for ch, x0, x1 in DIGITS:
    add('d' + ch, cut(x0, 3, x1, 21))
# 生命图标：原版从同一张样张的 (0,25) 取 20×30 的单元格。
# 但第 20 列（样张 x=19）不是星，是右边那块红色色块经 JPEG 压出来的暗红边（25,2,3）；
# 去黑乘回去会变成 alpha 41~65 的纯红，贴在 HUD 上就是一道红褐色竖线（2026-12-11 用户报）。
# 原版截图里这一列是 (3,5,4) 的近黑，等于看不见 —— 所以只取前 19 列（星的真实墨迹 15..33 共 19 列）
add('life', cut(0, 25, 18, 54))
# 标签（原版单元格 y=62..91，与 BitBlt 源矩形一致）
for name, x0, x1 in LABELS:
    add('w' + name, cut(x0, 62, x1, 91))
# 难度名：y=94 的真实斜体行，节距 50
for name, x0, x1 in DIFFS:
    add('f' + name, cut(x0, 94, x1, 123))
# 关卡名：按实测宽度逐个裁，不做统一宽度
for i, nm in enumerate(LEVEL_NAMES):
    y0 = LEVEL_Y0 + i * LEVEL_STEP
    add('l%d' % i, cut(3, y0, 3 + LEVEL_W[i] - 1, y0 + 22))
# 时间条渐变
add('bar', cut(20, 24, 319, 39))

# 打包成一张横条图集
pad = 1
total_w = sum(p[1].width + pad for p in pieces) + pad
max_h = max(p[1].height for p in pieces)
atlas = Image.new('RGBA', (total_w, max_h), (0, 0, 0, 0))
meta = {}
x = pad
for name, img, ox, oy in pieces:
    atlas.paste(img, (x, 0))
    meta[name] = {'x': x, 'y': 0, 'w': img.width, 'h': img.height, 'ox': ox, 'oy': oy}
    x += img.width + pad

os.makedirs(OUT, exist_ok=True)
atlas.save(os.path.join(OUT, 'hud_atlas.png'))
json.dump(meta, open(os.path.join(OUT, 'hud_atlas.json'), 'w', encoding='utf-8'),
          ensure_ascii=False, indent=1)

print('图集 %dx%d  共 %d 块' % (atlas.width, atlas.height, len(pieces)))
for name, img, ox, oy in pieces:
    print('  %-10s %2dx%2d  off(%d,%d)' % (name, img.width, img.height, ox, oy))
