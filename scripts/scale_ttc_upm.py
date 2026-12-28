import struct, os, sys

SRC = sys.argv[1] if len(sys.argv) > 1 else 'PingFangUI.ttc'
DST = sys.argv[2] if len(sys.argv) > 2 else 'PingFangUI-1028.ttc'
OLD_UPM = 2048
NEW_UPM = 1028
SCALE = NEW_UPM / OLD_UPM

def sc(v):
    return int(round(v * SCALE))

def calc_checksum(buf):
    pad = (4 - (len(buf) % 4)) % 4
    if pad:
        buf = buf + b'\x00' * pad
    # Sum uint32 big-endian mod 2^32
    total = 0
    for (w,) in struct.iter_unpack('>I', buf):
        total = (total + w) & 0xFFFFFFFF
    return total

def parse_simple_glyph(raw):
    nc, xMin, yMin, xMax, yMax = struct.unpack('>hhhhh', raw[:10])
    assert nc >= 0
    pos = 10
    end_pts = list(struct.unpack(f'>{nc}H', raw[pos:pos + 2*nc]))
    pos += 2 * nc
    instr_len = struct.unpack('>H', raw[pos:pos + 2])[0]
    pos += 2
    instr = raw[pos:pos + instr_len]
    pos += instr_len
    n_pts = (end_pts[-1] + 1) if nc > 0 else 0

    flags = []
    while len(flags) < n_pts:
        fl = raw[pos]; pos += 1
        flags.append(fl)
        if fl & 0x08:  # repeat
            rep = raw[pos]; pos += 1
            flags.extend([fl] * rep)
    assert len(flags) == n_pts

    xs = []
    cur_x = 0
    for fl in flags:
        x_short = bool(fl & 0x02)
        x_same = bool(fl & 0x10)
        if x_short:
            dx = raw[pos]; pos += 1
            cur_x += dx if x_same else -dx
        else:
            if not x_same:
                dx = struct.unpack('>h', raw[pos:pos+2])[0]; pos += 2
                cur_x += dx
        xs.append(cur_x)

    ys = []
    cur_y = 0
    for fl in flags:
        y_short = bool(fl & 0x04)
        y_same = bool(fl & 0x20)
        if y_short:
            dy = raw[pos]; pos += 1
            cur_y += dy if y_same else -dy
        else:
            if not y_same:
                dy = struct.unpack('>h', raw[pos:pos+2])[0]; pos += 2
                cur_y += dy
        ys.append(cur_y)

    return end_pts, instr, flags, xs, ys

def encode_simple_glyph(end_pts, instr, orig_flags, xs, ys):
    nc = len(end_pts)
    n_pts = len(xs)
    if n_pts > 0:
        xMin, xMax = min(xs), max(xs)
        yMin, yMax = min(ys), max(ys)
    else:
        xMin = yMin = xMax = yMax = 0

    # Compute deltas & flags (preserve on-curve bit 0x01 and overlap_simple 0x40)
    out_flags = bytearray()
    x_bytes = bytearray()
    y_bytes = bytearray()

    prev_x = 0
    prev_y = 0
    raw_fl = []
    for i in range(n_pts):
        dx = xs[i] - prev_x
        dy = ys[i] - prev_y
        prev_x = xs[i]
        prev_y = ys[i]

        fl = orig_flags[i] & 0x41  # on-curve | overlap-simple
        if dx == 0:
            fl |= 0x10  # X_IS_SAME
        elif -255 <= dx <= 255:
            fl |= 0x02  # X_SHORT_VECTOR
            if dx > 0:
                fl |= 0x10
                x_bytes.append(dx)
            else:
                x_bytes.append(-dx)
        else:
            x_bytes.extend(struct.pack('>h', dx))

        if dy == 0:
            fl |= 0x20  # Y_IS_SAME
        elif -255 <= dy <= 255:
            fl |= 0x04  # Y_SHORT_VECTOR
            if dy > 0:
                fl |= 0x20
                y_bytes.append(dy)
            else:
                y_bytes.append(-dy)
        else:
            y_bytes.extend(struct.pack('>h', dy))
        raw_fl.append(fl)

    # RLE compress flags
    i = 0
    while i < len(raw_fl):
        fl = raw_fl[i]
        rep = 0
        while i + 1 + rep < len(raw_fl) and raw_fl[i + 1 + rep] == fl and rep < 255:
            rep += 1
        if rep > 0:
            out_flags.append(fl | 0x08)
            out_flags.append(rep)
        else:
            out_flags.append(fl)
        i += 1 + rep

    hdr = struct.pack('>hhhhh', nc, xMin, yMin, xMax, yMax)
    epts = struct.pack(f'>{nc}H', *end_pts) if nc else b''
    il = struct.pack('>H', len(instr))
    out = bytearray(hdr) + epts + il + instr + out_flags + x_bytes + y_bytes
    # Pad each glyph to 2-byte boundary (4-byte is safe too)
    if len(out) % 4:
        out.extend(b'\x00' * (4 - len(out) % 4))
    return bytes(out), (xMin, yMin, xMax, yMax)

with open(SRC, 'rb') as f:
    src = f.read()

tag, major, minor, nf = struct.unpack('>4sHHI', src[:12])
assert tag == b'ttcf'
font_offs = list(struct.unpack(f'>{nf}I', src[12:12 + 4*nf]))

# Parse all subfont table directories
subfonts = []
unique_tables = {}  # (old_off, old_len) -> bytes
for fo in font_offs:
    sfnt, nt, sr, es, rs = struct.unpack('>IHHHH', src[fo:fo+12])
    entries = []
    for i in range(nt):
        eo = fo + 12 + i * 16
        t_tag, csum, toff, tlen = struct.unpack('>4sIII', src[eo:eo+16])
        entries.append((t_tag, csum, toff, tlen))
        key = (toff, tlen)
        if key not in unique_tables:
            unique_tables[key] = src[toff:toff+tlen]
    subfonts.append((sfnt, sr, es, rs, entries))

# Identify shared tables
t0_map = {t[0].decode('ascii'): (t[2], t[3]) for t in subfonts[0][4]}
head_key = t0_map['head']
hhea_key = t0_map['hhea']
hmtx_key = t0_map['hmtx']
glyf_key = t0_map['glyf']
loca_key = t0_map['loca']
maxp_key = t0_map['maxp']
post_key = t0_map['post']
os2_keys = set(
    (t[2], t[3]) for _, _, _, _, entries in subfonts for t in entries if t[0] == b'OS/2'
)

num_glyphs = struct.unpack('>H', unique_tables[maxp_key][4:6])[0]
num_hmetrics = struct.unpack('>H', unique_tables[hhea_key][34:36])[0]
old_loca = unique_tables[loca_key]
locas = struct.unpack(f'>{num_glyphs+1}I', old_loca)
old_glyf = unique_tables[glyf_key]

# 1. Scale glyf & build new loca
new_glyf = bytearray()
new_locas = [0]
g_bboxes = [None] * num_glyphs
gxMin, gyMin, gxMax, gyMax = 32767, 32767, -32768, -32768

for gid in range(num_glyphs):
    o1, o2 = locas[gid], locas[gid+1]
    if o1 == o2:
        new_locas.append(len(new_glyf))
        g_bboxes[gid] = None
        continue
    raw = old_glyf[o1:o2]
    end_pts, instr, flags, xs, ys = parse_simple_glyph(raw)
    sxs = [sc(x) for x in xs]
    sys_ = [sc(y) for y in ys]
    enc, bb = encode_simple_glyph(end_pts, instr, flags, sxs, sys_)
    new_glyf.extend(enc)
    new_locas.append(len(new_glyf))
    g_bboxes[gid] = bb
    if len(sxs) > 0:
        gxMin = min(gxMin, bb[0])
        gyMin = min(gyMin, bb[2] if False else bb[1])
        gxMax = max(gxMax, bb[2])
        gyMax = max(gyMax, bb[3])

new_loca = struct.pack(f'>{num_glyphs+1}I', *new_locas)

# 2. Scale hmtx and compute new hhea horizontal metrics
old_hmtx = unique_tables[hmtx_key]
new_hmtx = bytearray()
adv_max = 0
min_lsb = 32767
min_rsb = 32767
x_max_ext = -32768
last_aw = 0

for gid in range(num_glyphs):
    if gid < num_hmetrics:
        aw, lsb = struct.unpack('>Hh', old_hmtx[gid*4:gid*4+4])
        saw = sc(aw)
        slsb = sc(lsb)
        new_hmtx.extend(struct.pack('>Hh', saw, slsb))
        last_aw = saw
    else:
        (lsb,) = struct.unpack('>h', old_hmtx[num_hmetrics*4 + (gid - num_hmetrics)*2 : num_hmetrics*4 + (gid - num_hmetrics)*2 + 2])
        slsb = sc(lsb)
        new_hmtx.extend(struct.pack('>h', slsb))
        saw = last_aw

    bb = g_bboxes[gid]
    if bb is not None:
        adv_max = max(adv_max, saw)
        min_lsb = min(min_lsb, slsb)
        glyph_w = bb[2] - bb[0]
        rsb = saw - slsb - glyph_w
        min_rsb = min(min_rsb, rsb)
        x_max_ext = max(x_max_ext, slsb + glyph_w)

# 3. Scale hhea
hhea_b = bytearray(unique_tables[hhea_key])
asc, desc, lg = struct.unpack('>hhh', hhea_b[4:10])
struct.pack_into('>hhhHhhh', hhea_b, 4, sc(asc), sc(desc), sc(lg), adv_max, min_lsb, min_rsb, x_max_ext)

# 4. Scale head
head_b = bytearray(unique_tables[head_key])
struct.pack_into('>I', head_b, 8, 0)  # zero checkSumAdjustment for now
struct.pack_into('>H', head_b, 18, NEW_UPM)
struct.pack_into('>hhhh', head_b, 36, gxMin, gyMin, gxMax, gyMax)

# 5. Scale post
post_b = bytearray(unique_tables[post_key])
upos, uthk = struct.unpack('>hh', post_b[8:12])
struct.pack_into('>hh', post_b, 8, sc(upos), sc(uthk))

# 6. Scale all 8 OS/2 tables
updated_tables = dict(unique_tables)
updated_tables[glyf_key] = bytes(new_glyf)
updated_tables[loca_key] = new_loca
updated_tables[hmtx_key] = bytes(new_hmtx)
updated_tables[hhea_key] = bytes(hhea_b)
updated_tables[head_key] = bytes(head_b)
updated_tables[post_key] = bytes(post_b)

for ok in os2_keys:
    ob = bytearray(unique_tables[ok])
    (avg_w,) = struct.unpack('>h', ob[2:4])
    struct.pack_into('>h', ob, 2, sc(avg_w))
    # subscript/superscript/strikeout (10 shorts at offset 10..30)
    vals10 = struct.unpack('>10h', ob[10:30])
    struct.pack_into('>10h', ob, 10, *(sc(v) for v in vals10))
    # sTypoAsc, sTypoDesc, sTypoLG, usWinAsc, usWinDesc (offset 68..78)
    sta, std_, stlg, uwa, uwd = struct.unpack('>hhhHH', ob[68:78])
    struct.pack_into('>hhhHH', ob, 68, sc(sta), sc(std_), sc(stlg), max(0, sc(uwa)), max(0, sc(uwd)))
    # sxHeight, sCapHeight (offset 86..90)
    if len(ob) >= 90:
        sxh, sch = struct.unpack('>hh', ob[86:90])
        struct.pack_into('>hh', ob, 86, sc(sxh), sc(sch))
    updated_tables[ok] = bytes(ob)

# Rebuild TTC layout
# Header: ttcf (12 bytes) + font_offs (4 * nf) + DSIG header if present (keep simple v2.0 header = 24 bytes extra)
# Preserve original header bytes after font_offs up to first font_off (if TTC v2.0)
first_fo = font_offs[0]
ttc_hdr_len = 12 + 4 * nf
extra_hdr = src[ttc_hdr_len:first_fo]
# Zero out DSIG fields in TTC v2.0 header (12 bytes: ulDsigTag, ulDsigLength, ulDsigOffset)
if len(extra_hdr) == 12:
    extra_hdr = b'\x00' * 12

# Compute new table directory offsets
out_buf = bytearray()
out_buf.extend(struct.pack('>4sHHI', b'ttcf', major, minor, nf))
new_font_offs = []
dir_cursor = ttc_hdr_len + len(extra_hdr)
for sfnt, sr, es, rs, entries in subfonts:
    new_font_offs.append(dir_cursor)
    dir_cursor += 12 + 16 * len(entries)
out_buf.extend(struct.pack(f'>{nf}I', *new_font_offs))
out_buf.extend(extra_hdr)

# Reserve space for all table directories
out_buf.extend(b'\x00' * (dir_cursor - len(out_buf)))

# Lay out unique tables (4-byte aligned), preserving original ordering
new_table_loc = {}  # old_key -> (new_off, new_len, csum)
for old_key in sorted(updated_tables.keys(), key=lambda k: k[0]):
    tdata = updated_tables[old_key]
    pad = (4 - (len(out_buf) % 4)) % 4
    if pad:
        out_buf.extend(b'\x00' * pad)
    noff = len(out_buf)
    nlen = len(tdata)
    csum = calc_checksum(tdata)
    out_buf.extend(tdata)
    new_table_loc[old_key] = (noff, nlen, csum)

# Write table directories for all subfonts
for idx, (sfnt, sr, es, rs, entries) in enumerate(subfonts):
    fo = new_font_offs[idx]
    struct.pack_into('>IHHHH', out_buf, fo, sfnt, len(entries), sr, es, rs)
    for j, (t_tag, _, old_off, old_len) in enumerate(entries):
        noff, nlen, csum = new_table_loc[(old_off, old_len)]
        eo = fo + 12 + j * 16
        struct.pack_into('>4sIII', out_buf, eo, t_tag, csum, noff, nlen)

# Update head.checkSumAdjustment based on font #0
head_new_off, head_new_len, _ = new_table_loc[head_key]
# Whole-file checksum mod 2^32 (for TTC, fontTools sets checkSumAdjustment = (0xB1B0AFBA - file_sum) & 0xFFFFFFFF)
file_sum = calc_checksum(bytes(out_buf))
adj = (0xB1B0AFBA - file_sum) & 0xFFFFFFFF
struct.pack_into('>I', out_buf, head_new_off + 8, adj)

with open(DST, 'wb') as f:
    f.write(out_buf)

print(f'Wrote {DST}: {len(out_buf)} bytes (was {len(src)} bytes)')
print(f'UPM: {OLD_UPM} -> {NEW_UPM}, bbox: ({gxMin}, {gyMin}, {gxMax}, {gyMax})')
print(f'hhea: asc={sc(asc)}, desc={sc(desc)}, advMax={adv_max}, minLSB={min_lsb}, minRSB={min_rsb}, xMaxExt={x_max_ext}')
print(f'num_fonts={nf}, unique_tables={len(new_table_loc)}')
