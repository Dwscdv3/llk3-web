# -*- coding: utf-8 -*-
"""
从 LLK3Full.exe (Inno Setup 4.0.10 安装包) 解出的 Kawai.EXE 中提取图片 / MIDI / WAV 资源,
并把 MAIN*.D4S 图片包与 EXE 内嵌图片一并导出。

用法:
    python tools/extract_assets.py
前置条件:
    - extracted_installer/app/Kawai.EXE          (innoextract 解包结果)
    - work/Kawai.unpacked.exe                   (upx -d 解包结果)
    - extracted_installer/app/KAWAI30.CHM       (帮助文件, 7z 已解出到 extracted/chm)
输出:
    extracted/images/...  extracted/midi/...  extracted/wav/...
    extracted/manifest.csv
"""
import struct
import io
import os
import csv
import json
import hashlib
import wave

from PIL import Image, ImageFile, ImageDraw
import numpy as np

ImageFile.LOAD_TRUNCATED_IMAGES = True

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "extracted_installer", "app")
EXE = os.path.join(ROOT, "work", "Kawai.unpacked.exe")
CHM = os.path.join(ROOT, "extracted", "chm")
OUT = os.path.join(ROOT, "extracted")

IMG = os.path.join(OUT, "images")
DIRS = {
    "tiles": os.path.join(IMG, "tiles"),
    "backgrounds": os.path.join(IMG, "backgrounds"),
    "ui": os.path.join(IMG, "ui"),
    "help": os.path.join(IMG, "help"),
    "midi": os.path.join(OUT, "midi"),
    "wav": os.path.join(OUT, "wav"),
}
MANIFEST = []


def ensure_dirs():
    for d in DIRS.values():
        os.makedirs(d, exist_ok=True)


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def add_manifest(category, name, rel, data, width=None, height=None, note=""):
    path = os.path.join(OUT, rel)
    MANIFEST.append({
        "类别": category,
        "文件": rel.replace("\\", "/"),
        "字节": len(data) if data is not None else os.path.getsize(path),
        "宽": width or "",
        "高": height or "",
        "sha256": sha256(data) if data is not None else sha256(open(path, "rb").read()),
        "说明": note,
    })


# --------------------------------------------------------------------------
# PE 资源解析
# --------------------------------------------------------------------------
class PE:
    def __init__(self, path):
        self.b = open(path, "rb").read()
        b = self.b
        e = struct.unpack_from("<I", b, 0x3C)[0]
        nsec = struct.unpack_from("<H", b, e + 6)[0]
        optsz = struct.unpack_from("<H", b, e + 20)[0]
        self.secs = []
        for i in range(nsec):
            off = e + 24 + optsz + i * 40
            name = b[off:off + 8].rstrip(b"\0").decode("latin1")
            vs, va, rs, ro = struct.unpack_from("<IIII", b, off + 8)
            self.secs.append((name, va, vs, ro, rs))
        self.base = struct.unpack_from("<I", b, e + 24 + 112)[0]

    def off(self, rva):
        for name, va, vs, ro, rs in self.secs:
            if va <= rva < va + max(vs, rs):
                return ro + (rva - va)
        raise ValueError(hex(rva))

    def entries(self, off):
        n = struct.unpack_from("<H", self.b, off + 12)[0]
        m = struct.unpack_from("<H", self.b, off + 14)[0]
        return [struct.unpack_from("<II", self.b, off + 16 + i * 8) for i in range(n + m)]

    def name_id(self, nm):
        if nm & 0x80000000:
            no = self.off(self.base + (nm & 0x7FFFFFFF))
            ln = struct.unpack_from("<H", self.b, no)[0]
            return self.b[no + 2:no + 2 + ln * 2].decode("utf-16le")
        return nm

    def resources(self):
        """yield (type_name, id_name, lang, data)"""
        for t, ptr in self.entries(self.off(self.base)):
            tname = self.name_id(t)
            for i, ptr2 in self.entries(self.off(self.base + (ptr & 0x7FFFFFFF))):
                iname = self.name_id(i)
                for l, ptr3 in self.entries(self.off(self.base + (ptr2 & 0x7FFFFFFF))):
                    doff, dsz = struct.unpack_from("<II", self.b, self.off(self.base + (ptr3 & 0x7FFFFFFF)))
                    o = self.off(doff)
                    yield tname, str(iname), l, self.b[o:o + dsz]


# --------------------------------------------------------------------------
# MIDI / WAV
# --------------------------------------------------------------------------
def smf_info(data):
    if data[:4] != b"MThd":
        return None
    ln = struct.unpack_from(">I", data, 4)[0]
    fmt, ntr, div = struct.unpack_from(">HHH", data, 8)
    pos = 8 + ln
    tracks = []
    for _ in range(ntr):
        if data[pos:pos + 4] != b"MTrk":
            return None
        tl = struct.unpack_from(">I", data, pos + 4)[0]
        tracks.append(data[pos + 8:pos + 8 + tl])
        pos += 8 + tl
    tempo = 500000
    notes = 0
    times = []
    for tr in tracks:
        i = 0
        t = 0
        run = None
        max_t = 0

        def vlq(i):
            v = 0
            while True:
                c = tr[i]
                i += 1
                v = (v << 7) | (c & 0x7F)
                if not c & 0x80:
                    return v, i

        while i < len(tr):
            d, i = vlq(i)
            t += d
            max_t = max(max_t, t)
            st = tr[i]
            if st == 0xFF:
                i += 1
                typ = tr[i]
                i += 1
                l, i = vlq(i)
                payload = tr[i:i + l]
                i += l
                if typ == 0x51 and l == 3:
                    tempo = struct.unpack(">I", b"\0" + payload)[0]
                continue
            if st in (0xF0, 0xF7):
                i += 1
                l, i = vlq(i)
                i += l
                continue
            if 0xF1 <= st <= 0xF6:
                i += 1
                continue
            if st & 0x80:
                run = st
                i += 1
            else:
                st = run
            hi = st & 0xF0
            if hi in (0x80, 0x90, 0xA0, 0xB0, 0xE0):
                if i + 1 >= len(tr):
                    break
                c = tr[i + 1]
                i += 2
                if hi == 0x90 and c > 0:
                    notes += 1
            elif hi in (0xC0, 0xD0):
                i += 1
            else:
                break
        times.append(max_t)
    ticks = max(times) if times else 0
    secs = ticks / float(div) * (tempo / 1e6)
    return {"format": fmt, "tracks": ntr, "division": div, "ticks": ticks,
            "duration": secs, "notes": notes, "trailing": len(data) - pos}


def wav_info(data):
    with wave.open(io.BytesIO(data)) as w:
        return {"channels": w.getnchannels(), "rate": w.getframerate(),
                "bits": w.getsampwidth() * 8, "frames": w.getnframes(),
                "duration": w.getnframes() / float(w.getframerate())}


# --------------------------------------------------------------------------
# 内嵌图片
# --------------------------------------------------------------------------
def find_jpeg(b, off):
    """从 SOI 开始, 逐个尝试 EOI, 返回能解码的最短完整 JPEG"""
    e = off
    while True:
        e = b.find(b"\xff\xd9", e + 2)
        if e < 0:
            return None
        try:
            im = Image.open(io.BytesIO(b[off:e + 2]))
            im.load()
            return im
        except Exception:
            continue


def gif_extent(b, off):
    q = off + 6
    w, h, packed, bg, asp = struct.unpack_from("<HHBBB", b, q)
    q += 7
    if packed & 0x80:
        q += 3 * (2 ** ((packed & 7) + 1))
    while q < len(b):
        c = b[q]
        if c == 0x3B:
            return q + 1
        if c == 0x21:
            q += 2
            while True:
                n = b[q]
                q += 1
                if n == 0:
                    break
                q += n
        elif c == 0x2C:
            q += 1
            lp = b[q + 8]
            q += 9
            if lp & 0x80:
                q += 3 * (2 ** ((lp & 7) + 1))
            q += 1
            while True:
                n = b[q]
                q += 1
                if n == 0:
                    break
                q += n
        else:
            return None
    return None


def save_gif(b, off, name, note):
    end = gif_extent(b, off)
    data = b[off:end] if end else b[off:off + 400000]
    im = Image.open(io.BytesIO(data))
    im.load()
    rel = os.path.join("images", "ui", name)
    im.save(os.path.join(OUT, rel))
    add_manifest("界面图片", name, rel, None, im.width, im.height, note + " GIF")
    return im


# --------------------------------------------------------------------------
def main():
    ensure_dirs()
    pe = PE(EXE)

    # 1) 资源: MIDI / CUSTOM(WAVE) / ICON
    counts = {"MIDI": 0, "CUSTOM": 0}
    icon_blob = None
    group_blob = None
    for tname, rid, lang, data in pe.resources():
        if tname == "MIDI":
            info = smf_info(data)
            if not info:
                raise SystemExit("bad midi " + rid)
            rel = os.path.join("midi", rid + ".mid")
            open(os.path.join(OUT, rel), "wb").write(data)
            add_manifest("MIDI", rid + ".mid", rel, data,
                         note=f"fmt{info['format']} {info['tracks']}轨 {info['notes']}音符 "
                              f"{info['duration']:.1f}s")
            counts["MIDI"] += 1
        elif tname == "CUSTOM":
            info = wav_info(data)
            rel = os.path.join("wav", rid + ".wav")
            open(os.path.join(OUT, rel), "wb").write(data)
            add_manifest("音效", rid + ".wav", rel, data,
                         note=f"{info['rate']}Hz {info['bits']}bit {info['channels']}ch "
                              f"{info['duration']:.2f}s")
            counts["CUSTOM"] += 1
        elif tname == 3:
            icon_blob = data
        elif tname == 14:
            group_blob = data
    if icon_blob:
        # 单图标 ICO 组装 (32x32, 8bpp)
        ico = struct.pack("<HHH", 0, 1, 1)
        ico += struct.pack("<BBBBHHII", 32, 32, 0, 0, 1, 8, len(icon_blob), 22)
        ico += icon_blob
        rel = os.path.join("images", "kawai.ico")
        open(os.path.join(OUT, rel), "wb").write(ico)
        add_manifest("图标", "kawai.ico", rel, ico, 32, 32, "RT_ICON 30001")

    # 2) D4S 图片包 (MAIN0/MAIN1/MAIN2)
    seen = {}
    for fn in ("MAIN0.D4S", "MAIN1.D4S", "MAIN2.D4S"):
        raw = open(os.path.join(APP, fn), "rb").read()
        if raw in seen:
            print(f"{fn}: 与 {seen[raw]} 完全相同, 跳过")
            continue
        seen[raw] = fn
        count = struct.unpack_from("<H", raw, 0)[0]
        off = 6
        for _ in range(count):
            size, dofs = struct.unpack_from("<II", raw, off)
            name = raw[off + 8:off + 27].rstrip(b" ").decode("latin1")
            off += 27
            blob = raw[max(0, dofs - 2):dofs + size + 2]
            s = blob.find(b"\xff\xd8\xff")
            if s < 0:
                print(f"  {fn}:{name} 非图片 ({blob[:8].hex(' ')})")
                continue
            e = blob.rfind(b"\xff\xd9")
            img = blob[s:e + 2]
            try:
                im = Image.open(io.BytesIO(img))
                im.load()
            except Exception as ex:
                print(f"  {fn}:{name} 解码失败 {ex}")
                continue
            if im.width < 16 or im.height < 16:
                print(f"  {fn}:{name} 占位图 {im.size}, 跳过")
                continue
            out_name = f"{fn.split('.')[0]}_{name}.jpg"
            rel = os.path.join("images", "backgrounds", out_name)
            open(os.path.join(OUT, rel), "wb").write(img)
            add_manifest("牌面/背景图片", out_name, rel, img, im.width, im.height,
                         f"来自 {fn} 索引项 '{name}'")
            print(f"  {fn}:{name} -> {im.size}")

    # 3) EXE 内嵌图片 (VB6 表单资源)
    b = open(EXE, "rb").read()
    # 3.1 GIF: 启动画面 370x360, 图解说 640x376, 箭头 20x21
    for off, name, note in [(0x94F0, "splash_cps.gif", "启动/关于画面 (CPS CHEN PROGRAM STUDY)"),
                            (0x23ED1, "help_diagram.gif", "帮助说明图 (折线规则)"),
                            (0x326FD, "cursor_arrow.gif", "选牌鼠标指针 20x21")]:
        save_gif(b, off, name, note)
    # 3.2 JPEG
    for off, name, note in [(0x327BC, "title_screen.jpg", "标题画面 640x480"),
                            (0x42CC2, "pause_screen.jpg", "暂停画面 (含菜单热键)"),
                            (0x508CB, "options_panel.jpg", "选项/热键面板"),
                            (0x60C6B, "tile_atlas.jpg", "牌面图集 9列x17行, 单元 40x36")]:
        im = find_jpeg(b, off)
        if not im:
            print("跳过", name)
            continue
        rel = os.path.join("images", "ui", name)
        im.save(os.path.join(OUT, rel), quality=95)
        add_manifest("界面图片", name, rel, None, im.width, im.height, note)
        print(name, im.size)

    # 4) 切分牌面图集
    #    360x612, 实测节距: 彩色牌面/剪影为 40 宽 x 50 高、9 列 x 5 行;
    #    底部是 46x56 的立体色块, 6 列 x 2 行 (+1 个掩码列).
    atlas = Image.open(os.path.join(OUT, "images", "ui", "tile_atlas.jpg")).convert("RGB")
    CW, CH = 40, 50
    tile_dir = DIRS["tiles"]
    saved = 0

    def is_blank(cell):
        """全黑或全白(含 JPEG 噪声)都视为空格"""
        arr = np.asarray(cell).astype(int)
        return ((arr <= 16).all(axis=2).mean() > 0.97
                or (arr >= 245).all(axis=2).mean() > 0.97)

    for r in range(5):
        for c in range(9):
            box = (c * CW, r * CH, (c + 1) * CW, (r + 1) * CH)
            sprite = atlas.crop(box)
            if not is_blank(sprite):
                kind = f"tile_{r}_{c}.png"
                sprite.save(os.path.join(tile_dir, kind))
                MANIFEST.append({"类别": "牌面切图", "文件": f"images/tiles/{kind}",
                                 "字节": os.path.getsize(os.path.join(tile_dir, kind)),
                                 "宽": CW, "高": CH,
                                 "sha256": sha256(open(os.path.join(tile_dir, kind), "rb").read()),
                                 "说明": f"彩色牌面 行{r} 列{c} (40x50)"})
                saved += 1
            mask = atlas.crop((c * CW, (r + 5) * CH, (c + 1) * CW, (r + 6) * CH))
            if not is_blank(mask):
                kind = f"silhouette_{r}_{c}.png"
                mask.save(os.path.join(tile_dir, kind))
                MANIFEST.append({"类别": "牌面切图", "文件": f"images/tiles/{kind}",
                                 "字节": os.path.getsize(os.path.join(tile_dir, kind)),
                                 "宽": CW, "高": CH,
                                 "sha256": sha256(open(os.path.join(tile_dir, kind), "rb").read()),
                                 "说明": f"黑色剪影/遮罩 行{r} 列{c} (40x50)"})
                saved += 1
    # 色块是 46x56（不是 46x50）：反编译 0x480e30 里正面/选中两套绘制的
    # BitBlt 源矩形都是 46x56，掩码取 (276,500)、彩色取 (列*46, 500 或 556)，
    # 即两行色块的行距 56，正面 40x50 + 右侧 6px 斜面 + 底部 6px 斜面。
    BW, BH, BY = 46, 56, 500
    for r in range(2):
        for c in range(6):
            box = (c * BW, BY + r * BH, (c + 1) * BW, BY + (r + 1) * BH)
            blk = atlas.crop(box)
            if is_blank(blk):
                continue
            kind = f"frame_{r}_{c}.png"
            blk.save(os.path.join(tile_dir, kind))
            MANIFEST.append({"类别": "牌面切图", "文件": f"images/tiles/{kind}",
                             "字节": os.path.getsize(os.path.join(tile_dir, kind)),
                             "宽": BW, "高": BH,
                             "sha256": sha256(open(os.path.join(tile_dir, kind), "rb").read()),
                             "说明": f"立体色块 行{r} 列{c} (46x56)"})
            saved += 1
    atlas.crop((0, BY, atlas.width, atlas.height)).save(
        os.path.join(IMG, "ui", "frame_blocks_strip.png"))
    add_manifest("界面图片", "frame_blocks_strip.png", "images/ui/frame_blocks_strip.png",
                 None, atlas.width, atlas.height - BY, "图集底部色块条 (6列x2行, 46x56)")
    print("切出牌面单元", saved)

    # 5) CHM 帮助图片
    if os.path.isdir(CHM):
        for fn in sorted(os.listdir(CHM)):
            if fn.lower().endswith((".jpg", ".gif", ".png")):
                data = open(os.path.join(CHM, fn), "rb").read()
                rel = os.path.join("images", "help", fn)
                open(os.path.join(OUT, rel), "wb").write(data)
                im = Image.open(io.BytesIO(data))
                add_manifest("帮助图片", fn, rel, data, im.width, im.height, "来自 KAWAI30.CHM")

    # 6) 预览图: 图集网格 + 背景缩略图
    Z = 2
    prev = atlas.resize((atlas.width * Z, atlas.height * Z), Image.NEAREST)
    dr = ImageDraw.Draw(prev)
    for c in range(10):
        dr.line([(c * 40 * Z, 0), (c * 40 * Z, 500 * Z)], fill=(0, 255, 0))
    for r in range(11):
        dr.line([(0, r * 50 * Z), (prev.width, r * 50 * Z)], fill=(0, 255, 0))
    for c in range(8):
        dr.line([(c * 46 * Z, 500 * Z), (c * 46 * Z, prev.height)], fill=(255, 160, 0))
    dr.line([(0, 550 * Z), (prev.width, 550 * Z)], fill=(255, 160, 0))
    prev.save(os.path.join(IMG, "tiles_preview.png"))
    add_manifest("预览", "tiles_preview.png", "images/tiles_preview.png", None,
                 prev.width, prev.height, "图集切分网格 (牌面 40x50, 色块 46x56)")

    bgs = sorted(f for f in os.listdir(DIRS["backgrounds"]) if f.lower().endswith(".jpg"))
    cw, chh = 260, 220
    sheet = Image.new("RGB", (4 * cw, ((len(bgs) + 3) // 4) * chh), (24, 24, 24))
    dr = ImageDraw.Draw(sheet)
    for i, fn in enumerate(bgs):
        im = Image.open(os.path.join(DIRS["backgrounds"], fn))
        im.thumbnail((cw - 12, chh - 34))
        x, y = (i % 4) * cw, (i // 4) * chh
        sheet.paste(im, (x + (cw - im.width) // 2, y + 6))
        dr.text((x + 6, y + chh - 24), f"{fn}  {Image.open(os.path.join(DIRS['backgrounds'], fn)).size}",
                fill=(255, 255, 255))
    sheet.save(os.path.join(IMG, "backgrounds_preview.png"))
    add_manifest("预览", "backgrounds_preview.png", "images/backgrounds_preview.png", None,
                 sheet.width, sheet.height, "D4S 牌面/背景缩略图")

    with open(os.path.join(OUT, "manifest.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["类别", "文件", "字节", "宽", "高", "sha256", "说明"])
        w.writeheader()
        w.writerows(MANIFEST)
    print("资源计数", counts)
    print("清单条目", len(MANIFEST))


if __name__ == "__main__":
    main()


