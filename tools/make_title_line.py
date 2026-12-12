"""生成「标题页底部 CPS 那行字」的叠加层（黑色做透明键）。

原版标题页 = 标题图（640×480 @ 64,70）+ 一行 CHEN PROGRAM STUDY（x243..522 / y546..568）。
这行字不在 title_screen.jpg 里，也不在可执行文件的图片资源里（DIB/GIF/JPEG 都扫过），
是程序拿字模条另贴上去的：字形与 options_panel.jpg 顶部那块（x227..504 / y4..20）完全同形
（掩膜 IoU 0.957），但程序渲染得更亮更黄，直接用字模条会偏暗。

做法：直接取原版客户区截图这一块的真实像素，把近黑像素当透明键（alpha=0），
其余保持不透明。这样只有字形本身覆盖画面，背后标题图的内容能透上来（叠加区会碰到
标题图最后几行的微光）。绘制时用默认的 source-over 即可。

用法: python tools/make_title_line.py
输出: extracted/images/ui/title_cps_line.png（RGBA，280×24）
"""
import os

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT = os.path.join(ROOT, 'run', 'scene_title.png')
OUTP = os.path.join(ROOT, 'extracted', 'images', 'ui', 'title_cps_line.png')

LX, LY = 243, 546        # 叠加层左上角（含字的深色描边）
LW, LH = 280, 24
KEY = 8                  # 三通道都 <= 8 视为黑底，透明

shot = np.asarray(Image.open(SHOT).convert('RGB'), dtype=np.uint8)
patch = shot[LY:LY + LH, LX:LX + LW]

rgba = np.dstack([patch, np.full((LH, LW), 255, np.uint8)])
black = patch.max(axis=2) <= KEY
rgba[black, 3] = 0

Image.fromarray(rgba, 'RGBA').save(OUTP)
print('叠加层 %dx%d  不透明像素 %d / %d（黑底抠掉 %d） -> %s' % (
    LW, LH, (~black).sum(), LW * LH, black.sum(), os.path.relpath(OUTP, ROOT)))
