"""把 DLS 的采样数据搬进一条 AAC 流，运行时回填（build_web.py --dls=aac）。

为什么要这么绕：DLS 里 92% 的体积是 PCM 采样，而采样段数多（本例 246 段）、
平均只有 5.9 KB，装成 SF3 的独立 Ogg Vorbis 流光 codebook 头就要 700 KB。
AAC 的帧头只有 7 字节，把 246 段首尾相接成**一条**流，容器开销只付一次。

构建期（pack）：
  1. 逐个 wave 的 data 载荷后面追加 TAIL_PAD 帧静音，首尾相接成 22 050 Hz 单声道 PCM；
  2. ffmpeg 编成 m4a（默认 48 kbps）；
  3. 把这些 data 载荷清零 —— 布局一点不动，于是 ptbl 的 cue、wsmp 循环点、
     wlnk 索引全都不用重算，运行时写回原偏移即可；
  4. 输出偏移表 [[data_payload_off, frames], ...]，顺序即流内顺序。

运行时（index.html 注入的加载器）：
  用 22 050 Hz 的 AudioContext.decodeAudioData 解出 Float32 → Int16 → 按偏移 memcpy。

实测坑（都验过）：
  * decodeAudioData 会把结果重采样到 AudioContext 的速率，默认 48 kHz，
    必须 new AudioContext({sampleRate: 22050}) 才是原始速率；
  * AAC 往返长度不精确（整条 40 秒流差 −10 帧，单段 −3~−11 帧），
    所以每段尾部垫 TAIL_PAD 帧静音兜底，写回时只写 frames 帧、多余丢弃。

只有 fmt = (1, 1, 22050, 16) 的 wave 参与压缩；其它（本例只有 1 段 24 000 Hz）
原样留在骨架里 —— 单条流没法混两种采样率，而那一段才几 KB。
"""
import os
import struct
import subprocess

FFMPEG_CANDIDATES = (
    r'C:\Program Files\ImageMagick-7.1.1-Q8\ffmpeg.exe',
    'ffmpeg',
)
QAAC_CANDIDATES = (
    r'C:\Standalone\.bin\qaac64.exe',
    r'C:\Standalone\.bin\qaac.exe',
    'qaac64',
    'qaac',
)
TAIL_PAD = 256          # 每段尾部垫的静音帧数，兜住 AAC 尾部裁剪
BASE_RATE = 22050       # 参与压缩的采样率
BASE_FMT = (1, 1, BASE_RATE, 16)


def _u32(b, o):
    return struct.unpack('<I', b[o:o + 4])[0]


def _u16(b, o):
    return struct.unpack('<H', b[o:o + 2])[0]


def _chunks(buf, start, end):
    out = []
    off = start
    while off + 8 <= end:
        cid = buf[off:off + 4]
        sz = _u32(buf, off + 4)
        out.append((cid, off + 8, sz, off))
        off += 8 + sz + (sz & 1)
    return out


def _ffmpeg():
    for p in FFMPEG_CANDIDATES:
        if p == 'ffmpeg' or os.path.exists(p):
            return p
    raise SystemExit('找不到 ffmpeg，--dls=aac 需要它在 PATH 或 ImageMagick 目录里')


def _qaac():
    import shutil
    for p in QAAC_CANDIDATES:
        if os.path.exists(p):
            return p
        w = shutil.which(p)
        if w:
            return w
    raise SystemExit('找不到 qaac（找过 %s），--dls-enc=qaac 需要它' % ' / '.join(QAAC_CANDIDATES))


def _wav(pcm):
    import struct
    return (b'RIFF' + struct.pack('<I', 36 + len(pcm)) + b'WAVEfmt ' +
            struct.pack('<IHHIIHH', 16, 1, 1, BASE_RATE, BASE_RATE * 2, 2, 16) +
            b'data' + struct.pack('<I', len(pcm)) + pcm)


def _encode(pcm, out, kbps, enc='ffmpeg', he=False, vbr=None):
    """把拼接好的 PCM 编成一条 m4a。enc=ffmpeg|qaac，qaac 支持 --he 与 VBR。"""
    if enc == 'qaac':
        wav = out + '.wav'
        open(wav, 'wb').write(_wav(pcm))
        cmd = [_qaac(), '-o', out]
        if he:
            cmd.append('--he')
        if vbr is not None:
            cmd += ['-V', str(vbr)]
        else:
            cmd += ['--cbr', str(kbps)]
        cmd.append(wav)
    else:
        raw = out + '.raw'
        open(raw, 'wb').write(pcm)
        cmd = [_ffmpeg(), '-v', 'quiet', '-y',
               '-f', 's16le', '-ar', str(BASE_RATE), '-ac', '1', '-i', raw,
               '-c:a', 'aac', '-b:a', '%dk' % kbps, '-movflags', '+faststart', out]
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode:
        raise SystemExit('%s 编码失败：\n%s' % (enc, p.stderr.decode('utf-8', 'replace')[-800:]))
    return open(out, 'rb').read()


def waves(dls):
    """返回 [(fmt(tag,ch,rate,bits), data_off, data_len)]，data_off 指向 data 载荷。"""
    wv = [c for c in _chunks(dls, 12, len(dls))
          if c[0] == b'LIST' and dls[c[1]:c[1] + 4] == b'wvpl']
    if not wv:
        return []
    out = []
    for cid, body, sz, off in _chunks(dls, wv[0][1] + 4, wv[0][1] + wv[0][2]):
        fmt = doff = dlen = None
        for c2, b2, s2, o2 in _chunks(dls, body + 4, body + sz):
            if c2 == b'fmt ':
                fmt = (_u16(dls, b2), _u16(dls, b2 + 2), _u32(dls, b2 + 4), _u16(dls, b2 + 14))
            elif c2 == b'data':
                doff, dlen = b2, s2
        if fmt and doff is not None:
            out.append((fmt, doff, dlen))
    return out


def _split(dls, pad):
    """保持 DLS 布局；不同采样率的片段原样留在骨架里。"""
    items = [(fmt, off, ln) for fmt, off, ln in waves(dls)
             if fmt == BASE_FMT and ln >= 2]
    if not items:
        return None
    skel = bytearray(dls)
    pcm = bytearray()
    table = []
    for fmt, off, ln in items:
        frames = ln // 2
        pcm += dls[off:off + ln]
        pcm += bytes(pad * 2)
        table.append([off, frames])
        skel[off:off + ln] = bytes(ln)      # 清零，长度不变 → 布局不动
    return bytes(skel), bytes(pcm), table, len(items)


def pack_flac(dls):
    """无损发布版。编码前不加静音；用独立解码核对所有采样字节。"""
    parts = _split(dls, 0)
    if not parts:
        raise ValueError('波表缺少 22050 Hz PCM')
    skel, pcm, table, _ = parts
    ff = [_ffmpeg(), '-v', 'error']
    encoded = subprocess.run(ff + ['-f', 's16le', '-ar', str(BASE_RATE), '-ac', '1', '-i', 'pipe:0',
                                   '-metadata_header_padding', '0', '-compression_level', '12',
                                   '-f', 'flac', 'pipe:1'], input=pcm, stdout=subprocess.PIPE, check=True).stdout
    decoded = subprocess.run(ff + ['-f', 'flac', '-i', 'pipe:0', '-f', 's16le', 'pipe:1'],
                             input=encoded, stdout=subprocess.PIPE, check=True).stdout
    if decoded != pcm:
        raise ValueError('FLAC 编码往返校验失败')
    return skel, table, encoded


def pack(dls, kbps=48, tmpdir=None, enc='ffmpeg', he=False, vbr=None):
    """返回 (骨架字节, 拼接后的 PCM, 偏移表, AAC 字节, 统计)。没有可压的 wave 时返回 None。

    enc='qaac' 且 he=True 时用 HE-AAC（SBR）：核心降到 11 025、输出仍是 22 050。
    """
    parts = _split(dls, TAIL_PAD)
    if not parts:
        return None
    skel, pcm, table, count = parts
    if tmpdir is None:
        import tempfile
        tmpdir = tempfile.mkdtemp(prefix='dls_aac_')
    out = os.path.join(tmpdir, 'dls_aac.m4a')
    aac = _encode(bytes(pcm), out, kbps, enc=enc, he=he, vbr=vbr)
    info = {
        'waves': count, 'skipped': len(waves(dls)) - count,
        'pcm_bytes': 2 * sum(n for _, n in table),
        'aac_bytes': len(aac),
        'frames': sum(f for _, f in table),
        'kbps': kbps, 'enc': enc, 'he': he, 'vbr': vbr,
    }
    return bytes(skel), bytes(pcm), table, aac, info


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    import glob
    import gm_subset
    dls = open(os.path.join(root, 'gm.dls'), 'rb').read()
    sub, _ = gm_subset.build_subset(dls, sorted(glob.glob(os.path.join(root, 'extracted', 'midi', '*.mid'))))
    skel, pcm, table, aac, info = pack(sub)
    import zlib
    co = zlib.compressobj(9, zlib.DEFLATED, -15)
    z = co.compress(skel) + co.flush()
    print('子集 %d KB → 骨架 deflate %d KB（base64 %d KB）+ AAC %d KB（base64 %d KB），%d 段，跳过 %d 段'
          % (len(sub) / 1024, len(z) / 1024, len(z) * 4 / 3 / 1024,
             len(aac) / 1024, len(aac) * 4 / 3 / 1024, info['waves'], info['skipped']))


if __name__ == '__main__':
    main()
