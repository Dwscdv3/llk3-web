"""把 gm.dls 裁成「只有这 17 首 MIDI 用得到的 preset」（构建期调用）。

为什么能裁：曲目固定，MIDI 里用 CC0/CC32 bank select + program change 选音色，
状态机跑一遍就知道真正会被请求的 (bank, program)。gm.dls 有 235 个 preset、
495 个 wave，实测只需要 60 个 preset、246 个 wave —— 其余是整块死数据。

裁剪口径（保守）：
  * bank 0 的旋律音色：所有被请求过的 program 全部保留（不管当时 bank 状态）
  * 鼓：kit 0 / 8 / 16（曲目里 ch9 用过 0/8/10/16；10 按 GM 就近回退到 8）
  * 任何精确命中的 (bank, program)，例如 107.mid 的 bank 0x0100 prog 48
  * 曲目请求但 gm.dls 本来就没有的 bank（0x0002/0x1002/0x3800…）不补，
    原样也要回退，行为一致

重建要做两件事：ptbl 的 cue 偏移按新顺序重算、每个 region 的 wlnk.ulTableIndex
按新索引 remap。其余 chunk 原样搬运。

实测：3 360 KB → 1 580 KB（base64 后 4 480 → 2 107 KB），采样数据与原件逐字节一致。
"""
import glob
import os
import struct
import sys


def _u32(b, o):
    return struct.unpack('<I', b[o:o + 4])[0]


def _chunks(buf, start, end):
    """按 RIFF 规则遍历 [start,end) 里的同级 chunk。"""
    out = []
    off = start
    while off + 8 <= end:
        cid = buf[off:off + 4]
        sz = _u32(buf, off + 4)
        out.append((cid, off + 8, sz, off))
        off += 8 + sz + (sz & 1)
    return out


def _midi_requests(path):
    """跑一遍 MIDI，返回 (精确 (bank,prog) 集合, 旋律 program 集合, 鼓 program 集合)。"""
    b = open(path, 'rb').read()
    if b[:4] != b'MThd':
        return set(), set(), set()
    hlen = struct.unpack('>I', b[4:8])[0]
    ntrk = struct.unpack('>H', b[10:12])[0]
    off = 8 + hlen
    msb, lsb = {}, {}
    exact, mel, dr = set(), set(), set()
    for _ in range(ntrk):
        if b[off:off + 4] != b'MTrk':
            break
        ln = struct.unpack('>I', b[off + 4:off + 8])[0]
        end = off + 8 + ln
        p = off + 8
        run = None
        while p < end:
            while True:                        # delta time
                v = b[p]; p += 1
                if not v & 0x80:
                    break
            st = b[p]
            if st & 0x80:
                p += 1
                if st < 0xF0:
                    run = st
            else:
                st = run                       # running status
                if st is None:
                    p += 1
                    continue
            hi = st & 0xF0
            ch = st & 0x0F
            if hi in (0x80, 0x90, 0xA0, 0xE0):
                p += 2
            elif hi == 0xB0:
                c, val = b[p], b[p + 1]; p += 2
                if c == 0:
                    msb[ch] = val
                elif c == 32:
                    lsb[ch] = val
            elif hi in (0xC0, 0xD0):
                a = b[p]; p += 1
                if hi == 0xC0:
                    bank = (msb.get(ch, 0) << 8) | lsb.get(ch, 0)
                    if ch == 9:
                        dr.add(a)
                        exact.add((0x80000000 | bank, a))
                    else:
                        mel.add(a)
                        exact.add((bank, a))
            elif st == 0xFF:
                p += 1
                l2 = 0
                while True:
                    v = b[p]; p += 1
                    l2 = (l2 << 7) | (v & 0x7F)
                    if not v & 0x80:
                        break
                p += l2
            elif st in (0xF0, 0xF7):
                l2 = 0
                while True:
                    v = b[p]; p += 1
                    l2 = (l2 << 7) | (v & 0x7F)
                    if not v & 0x80:
                        break
                p += l2
            else:
                p += 1
        off = end
    return exact, mel, dr


def _riff(cid, payload):
    return cid + struct.pack('<I', len(payload)) + payload + (b'\x00' if len(payload) & 1 else b'')


DRUM_KEEP = (0, 8, 16)


def build_subset(dls_bytes, midi_paths):
    """返回 (子集 DLS 字节, 统计 dict)。midi_paths 为空时原样返回。"""
    d = dls_bytes
    exact, mel, dr = set(), set(), set()
    for f in midi_paths:
        e, a, b = _midi_requests(f)
        exact |= e
        mel |= a
        dr |= b
    if not midi_paths:
        return d, {'presets': 0, 'samples': 0, 'reason': 'no midi'}

    top = _chunks(d, 12, len(d))
    tm = {}
    for cid, body, sz, off in top:
        tm.setdefault(cid, []).append((body, sz, off))

    lins_body, lins_sz, _ = tm[b'LIST'][0]
    if d[lins_body:lins_body + 4] != b'lins':
        return d, {'presets': 0, 'samples': 0, 'reason': 'no lins'}

    # 1) 拆 instrument 表：记录每个 preset 的块位置与所有 region 的 wlnk 字段偏移
    insts = []
    for cid, body, sz, off in _chunks(d, lins_body + 4, lins_body + lins_sz):
        if cid != b'LIST' or d[body:body + 4] != b'ins ':
            continue
        bank = prog = None
        wl = []
        for c2, b2, s2, o2 in _chunks(d, body + 4, body + sz):
            if c2 == b'insh':
                bank, prog = _u32(d, b2 + 4), _u32(d, b2 + 8)
            elif c2 == b'LIST' and d[b2:b2 + 4] == b'lrgn':
                for c3, b3, s3, o3 in _chunks(d, b2 + 4, b2 + s2):
                    if c3 == b'LIST' and d[b3:b3 + 4] in (b'rgn2', b'rgn '):
                        for c4, b4, s4, o4 in _chunks(d, b3 + 4, b3 + s3):
                            if c4 == b'wlnk':
                                wl.append(b4 + 8)      # ulTableIndex 的数据位置
        insts.append((off, 8 + sz + (sz & 1), bank, prog, wl))

    # 2) 挑要留的 preset
    keep = []
    for off, ln, bank, prog, wl in insts:
        hit = (bank, prog) in exact
        if not hit and bank == 0:
            hit = prog in mel
        if not hit and (bank & 0x80000000):
            hit = prog in DRUM_KEEP
        if hit:
            keep.append((off, ln, bank, prog, wl))
    if not keep:
        return d, {'presets': 0, 'samples': 0, 'reason': 'no preset hit'}

    # 3) 波池：留下被引用的 wave，按原顺序重新编号
    wv_body, wv_sz, _ = tm[b'LIST'][1]
    if d[wv_body:wv_body + 4] != b'wvpl':
        return d, {'presets': 0, 'samples': 0, 'reason': 'no wvpl'}
    waves = [(off, 8 + sz + (sz & 1))
             for cid, body, sz, off in _chunks(d, wv_body + 4, wv_body + wv_sz)]

    used = []
    for off, ln, bank, prog, wl in keep:
        for w in wl:
            ti = _u32(d, w)
            if ti not in used:
                used.append(ti)
    order = sorted(used)
    remap = {old: new for new, old in enumerate(order)}

    lins_out = bytearray(b'lins')
    for off, ln, bank, prog, wl in keep:
        blk = bytearray(d[off:off + ln])
        for w in wl:
            blk[w - off:w - off + 4] = struct.pack('<I', remap[_u32(d, w)])
        lins_out += blk

    wvpl_out = bytearray(b'wvpl')
    cues = []
    for old in order:
        woff, wlen = waves[old]
        cues.append(len(wvpl_out) - 4)          # cue 相对 'wvpl' 类型之后第 0 字节
        wvpl_out += d[woff:woff + wlen]

    ptbl_payload = struct.pack('<II', 4, len(cues)) + struct.pack('<%dI' % len(cues), *cues)

    colh = _riff(b'colh', struct.pack('<I', len(keep)))
    vers = _riff(b'vers', d[tm[b'vers'][0][0]:tm[b'vers'][0][0] + tm[b'vers'][0][1]])
    msyn = _riff(b'msyn', d[tm[b'msyn'][0][0]:tm[b'msyn'][0][0] + tm[b'msyn'][0][1]])
    lins = _riff(b'LIST', bytes(lins_out))
    ptbl = _riff(b'ptbl', ptbl_payload)
    wvpl = _riff(b'LIST', bytes(wvpl_out))
    body = b'DLS ' + colh + vers + msyn + lins + ptbl + wvpl
    if b'LIST' in tm and len(tm[b'LIST']) > 2:      # 原始文件末尾的 INFO 块原样带上
        o, s, _ = tm[b'LIST'][2]
        body += _riff(b'LIST', d[o:o + s])
    out = b'RIFF' + struct.pack('<I', len(body)) + body
    return out, {'presets': len(keep), 'samples': len(order),
                 'total_presets': len(insts), 'total_samples': len(waves),
                 'in_bytes': len(d), 'out_bytes': len(out)}


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    dls = open(os.path.join(root, 'gm.dls'), 'rb').read()
    midis = sorted(glob.glob(os.path.join(root, 'extracted', 'midi', '*.mid')))
    out, info = build_subset(dls, midis)
    dst = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'work', '_gm_subset.dls')
    open(dst, 'wb').write(out)
    print('%s  %.0f KB → %.0f KB   preset %d  sample %d'
          % (dst, info.get('in_bytes', 0) / 1024, len(out) / 1024,
             info['presets'], info['samples']))


if __name__ == '__main__':
    main()
