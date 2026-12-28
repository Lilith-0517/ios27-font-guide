import struct, sys

SRC = sys.argv[1] if len(sys.argv) > 1 else 'PingFangUI-1028.ttc'
DST = sys.argv[2] if len(sys.argv) > 2 else 'PingFangUI-1028-punct.ttc'

def calc_checksum(buf):
    pad = (4 - (len(buf) % 4)) % 4
    if pad:
        buf = buf + b'\x00' * pad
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
        if fl & 0x08:
            rep = raw[pos]; pos += 1
            flags.extend([fl] * rep)
    xs, cur_x = [], 0
    for fl in flags:
        if fl & 0x02:
            dx = raw[pos]; pos += 1
            cur_x += dx if (fl & 0x10) else -dx
        elif not (fl & 0x10):
            cur_x += struct.unpack('>h', raw[pos:pos+2])[0]; pos += 2
        xs.append(cur_x)
    ys, cur_y = [], 0
    for fl in flags:
        if fl & 0x04:
            dy = raw[pos]; pos += 1
            cur_y += dy if (fl & 0x20) else -dy
        elif not (fl & 0x20):
            cur_y += struct.unpack('>h', raw[pos:pos+2])[0]; pos += 2
        ys.append(cur_y)
    return end_pts, instr, flags, xs, ys

def encode_simple_glyph(end_pts, instr, orig_flags, xs, ys):
    nc, n_pts = len(end_pts), len(xs)
    xMin, xMax = (min(xs), max(xs)) if n_pts else (0, 0)
    yMin, yMax = (min(ys), max(ys)) if n_pts else (0, 0)
    out_flags, x_bytes, y_bytes, raw_fl = bytearray(), bytearray(), bytearray(), []
    px = py = 0
    for i in range(n_pts):
        dx, dy = xs[i] - px, ys[i] - py
        px, py = xs[i], ys[i]
        fl = orig_flags[i] & 0x41
        if dx == 0: fl |= 0x10
        elif -255 <= dx <= 255:
            fl |= 0x02 | (0x10 if dx > 0 else 0)
            x_bytes.append(abs(dx))
        else: x_bytes.extend(struct.pack('>h', dx))
        if dy == 0: fl |= 0x20
        elif -255 <= dy <= 255:
            fl |= 0x04 | (0x20 if dy > 0 else 0)
            y_bytes.append(abs(dy))
        else: y_bytes.extend(struct.pack('>h', dy))
        raw_fl.append(fl)
    i = 0
    while i < len(raw_fl):
        fl = raw_fl[i]; rep = 0
        while i + 1 + rep < len(raw_fl) and raw_fl[i + 1 + rep] == fl and rep < 255:
            rep += 1
        if rep > 0:
            out_flags.append(fl | 0x08); out_flags.append(rep)
        else:
            out_flags.append(fl)
        i += 1 + rep
    out = bytearray(struct.pack('>hhhhh', nc, xMin, yMin, xMax, yMax))
    out += (struct.pack(f'>{nc}H', *end_pts) if nc else b'')
    out += struct.pack('>H', len(instr)) + instr + out_flags + x_bytes + y_bytes
    if len(out) % 4:
        out.extend(b'\x00' * (4 - len(out) % 4))
    return bytes(out), (xMin, yMin, xMax, yMax)

def get_cmap_map(cmap_data, chars):
    _, num = struct.unpack('>HH', cmap_data[:4])
    best = None
    for i in range(num):
        pid, eid, so = struct.unpack('>HHI', cmap_data[4+i*8:12+i*8])
        if (pid, eid) == (3, 10): best = so; break
        if (pid, eid) in ((3, 1), (0, 3), (0, 4)) and best is None: best = so
    fmt = struct.unpack('>H', cmap_data[best:best+2])[0]
    m = {}
    if fmt == 4:
        _, _, sc2 = struct.unpack('>HHH', cmap_data[best:best+6]); scnt = sc2 // 2
        ec = struct.unpack(f'>{scnt}H', cmap_data[best+14:best+14+2*scnt])
        stc = struct.unpack(f'>{scnt}H', cmap_data[best+16+2*scnt:best+16+4*scnt])
        idl = struct.unpack(f'>{scnt}h', cmap_data[best+16+4*scnt:best+16+6*scnt])
        irp = best + 16 + 6*scnt
        iro = struct.unpack(f'>{scnt}H', cmap_data[irp:irp+2*scnt])
        for c in chars:
            cp = ord(c)
            for si in range(scnt):
                if stc[si] <= cp <= ec[si]:
                    if iro[si] == 0: gid = (cp + idl[si]) & 0xFFFF
                    else:
                        gid = struct.unpack('>H', cmap_data[irp+2*si+iro[si]+2*(cp-stc[si]):irp+2*si+iro[si]+2*(cp-stc[si])+2])[0]
                        if gid: gid = (gid + idl[si]) & 0xFFFF
                    if gid: m[c] = gid
                    break
    elif fmt == 12:
        ng = struct.unpack('>I', cmap_data[best+12:best+16])[0]
        targets = set(ord(c) for c in chars)
        for gi in range(ng):
            sc, ec, sg = struct.unpack('>III', cmap_data[best+16+gi*12:best+28+gi*12])
            for cp in list(targets):
                if sc <= cp <= ec:
                    m[chr(cp)] = sg + (cp - sc); targets.discard(cp)
    return m

# Target trailing empty space (rsb) for closing/trailing punctuation
CLOSE_TARGET_RSB = {
    '，': 200,
    '。': 200,
    '、': 200,
    '；': 200,
    '：': 200,
    '！': 200,
    '？': 180,
    '）': 160,
    '》': 140,
    '】': 160,
    '」': 160,
    '』': 160,
    '〉': 140,
    '〕': 160,
}

# Target leading empty space (lsb) for opening brackets (shift glyph left)
OPEN_TARGET_LSB = {
    '（': 160,
    '《': 140,
    '【': 160,
    '「': 160,
    '『': 160,
    '〈': 140,
    '〔': 160,
}

with open(SRC, 'rb') as f:
    src = f.read()

tag, major, minor, nf = struct.unpack('>4sHHI', src[:12])
font_offs = list(struct.unpack(f'>{nf}I', src[12:12 + 4*nf]))

subfonts = []
unique_tables = {}
for fo in font_offs:
    sfnt, nt, sr, es, rs = struct.unpack('>IHHHH', src[fo:fo+12])
    entries = []
    for i in range(nt):
        t_tag, csum, toff, tlen = struct.unpack('>4sIII', src[fo+12+i*16:fo+28+i*16])
        entries.append((t_tag, csum, toff, tlen))
        key = (toff, tlen)
        if key not in unique_tables:
            unique_tables[key] = src[toff:toff+tlen]
    subfonts.append((sfnt, sr, es, rs, entries))

t0_map = {t[0].decode('ascii'): (t[2], t[3]) for t in subfonts[0][4]}
head_key = t0_map['head']
hhea_key = t0_map['hhea']
hmtx_key = t0_map['hmtx']
glyf_key = t0_map['glyf']
loca_key = t0_map['loca']
maxp_key = t0_map['maxp']
cmap_key = t0_map['cmap']

num_glyphs = struct.unpack('>H', unique_tables[maxp_key][4:6])[0]
num_hmetrics = struct.unpack('>H', unique_tables[hhea_key][34:36])[0]
old_loca = unique_tables[loca_key]
locas = struct.unpack(f'>{num_glyphs+1}I', old_loca)
old_glyf = unique_tables[glyf_key]
hmtx_b = bytearray(unique_tables[hmtx_key])

all_chars = ''.join(CLOSE_TARGET_RSB.keys()) + ''.join(OPEN_TARGET_LSB.keys())
cmap_map = get_cmap_map(unique_tables[cmap_key], all_chars)

# Build per-gid adjustments (avoid touching any gid twice)
gid_shift_x = {}
gid_new_aw = {}
changes_log = []

# Verify gid uniqueness before editing
for c, target_rsb in CLOSE_TARGET_RSB.items():
    if c not in cmap_map: continue
    gid = cmap_map[c]
    if gid >= num_hmetrics: continue
    aw, lsb = struct.unpack('>Hh', hmtx_b[gid*4:gid*4+4])
    o1, o2 = locas[gid], locas[gid+1]
    if o1 == o2: continue
    _, x1, y1, x2, y2 = struct.unpack('>hhhhh', old_glyf[o1:o1+10])
    rsb = aw - x2
    if aw >= 900 and rsb > target_rsb + 40:
        new_aw = x2 + target_rsb
        gid_new_aw[gid] = new_aw
        changes_log.append((c, gid, f'aw {aw} -> {new_aw} (rsb {rsb} -> {target_rsb})'))

for c, target_lsb in OPEN_TARGET_LSB.items():
    if c not in cmap_map: continue
    gid = cmap_map[c]
    if gid >= num_hmetrics or gid in gid_new_aw: continue
    aw, lsb = struct.unpack('>Hh', hmtx_b[gid*4:gid*4+4])
    o1, o2 = locas[gid], locas[gid+1]
    if o1 == o2: continue
    _, x1, y1, x2, y2 = struct.unpack('>hhhhh', old_glyf[o1:o1+10])
    if aw >= 900 and x1 > target_lsb + 40:
        shift = target_lsb - x1  # negative
        new_aw = aw + shift
        gid_shift_x[gid] = shift
        gid_new_aw[gid] = new_aw
        changes_log.append((c, gid, f'shiftX {shift}, aw {aw} -> {new_aw} (lsb {x1} -> {target_lsb})'))

# Rebuild glyf/loca with shifted opening brackets
new_glyf = bytearray()
new_locas = [0]
g_bboxes = [None] * num_glyphs
for gid in range(num_glyphs):
    o1, o2 = locas[gid], locas[gid+1]
    if o1 == o2:
        new_locas.append(len(new_glyf))
        continue
    raw = old_glyf[o1:o2]
    if gid in gid_shift_x:
        end_pts, instr, flags, xs, ys = parse_simple_glyph(raw)
        dx = gid_shift_x[gid]
        nxs = [x + dx for x in xs]
        enc, bb = encode_simple_glyph(end_pts, instr, flags, nxs, ys)
        new_glyf.extend(enc)
        g_bboxes[gid] = bb
    else:
        _, x1, y1, x2, y2 = struct.unpack('>hhhhh', raw[:10])
        new_glyf.extend(raw)
        g_bboxes[gid] = (x1, y1, x2, y2)
    new_locas.append(len(new_glyf))

new_loca = struct.pack(f'>{num_glyphs+1}I', *new_locas)

# Apply hmtx changes
for gid, new_aw in gid_new_aw.items():
    old_aw, old_lsb = struct.unpack('>Hh', hmtx_b[gid*4:gid*4+4])
    new_lsb = old_lsb + gid_shift_x.get(gid, 0)
    struct.pack_into('>Hh', hmtx_b, gid*4, new_aw, new_lsb)

# Recompute hhea horizontal bounds
adv_max = 0; min_lsb = 32767; min_rsb = 32767; x_max_ext = -32768; last_aw = 0
for gid in range(num_glyphs):
    if gid < num_hmetrics:
        aw, lsb = struct.unpack('>Hh', hmtx_b[gid*4:gid*4+4])
        last_aw = aw
    else:
        (lsb,) = struct.unpack('>h', hmtx_b[num_hmetrics*4 + (gid - num_hmetrics)*2 : num_hmetrics*4 + (gid - num_hmetrics)*2 + 2])
        aw = last_aw
    bb = g_bboxes[gid]
    if bb is not None:
        adv_max = max(adv_max, aw)
        min_lsb = min(min_lsb, lsb)
        gw = bb[2] - bb[0]
        min_rsb = min(min_rsb, aw - lsb - gw)
        x_max_ext = max(x_max_ext, lsb + gw)

hhea_b = bytearray(unique_tables[hhea_key])
asc, desc, lg = struct.unpack('>hhh', hhea_b[4:10])
struct.pack_into('>hhhHhhh', hhea_b, 4, asc, desc, lg, adv_max, min_lsb, min_rsb, x_max_ext)

head_b = bytearray(unique_tables[head_key])
struct.pack_into('>I', head_b, 8, 0)

updated_tables = dict(unique_tables)
updated_tables[glyf_key] = bytes(new_glyf)
updated_tables[loca_key] = new_loca
updated_tables[hmtx_key] = bytes(hmtx_b)
updated_tables[hhea_key] = bytes(hhea_b)
updated_tables[head_key] = bytes(head_b)

# Rebuild TTC
first_fo = font_offs[0]
ttc_hdr_len = 12 + 4 * nf
extra_hdr = b'\x00' * len(src[ttc_hdr_len:first_fo])
out_buf = bytearray(struct.pack('>4sHHI', b'ttcf', major, minor, nf))
new_font_offs = []
dir_cursor = ttc_hdr_len + len(extra_hdr)
for sfnt, sr, es, rs, entries in subfonts:
    new_font_offs.append(dir_cursor)
    dir_cursor += 12 + 16 * len(entries)
out_buf.extend(struct.pack(f'>{nf}I', *new_font_offs))
out_buf.extend(extra_hdr)
out_buf.extend(b'\x00' * (dir_cursor - len(out_buf)))

new_table_loc = {}
for old_key in sorted(updated_tables.keys(), key=lambda k: k[0]):
    tdata = updated_tables[old_key]
    pad = (4 - (len(out_buf) % 4)) % 4
    if pad: out_buf.extend(b'\x00' * pad)
    noff, nlen = len(out_buf), len(tdata)
    csum = calc_checksum(tdata)
    out_buf.extend(tdata)
    new_table_loc[old_key] = (noff, nlen, csum)

for idx, (sfnt, sr, es, rs, entries) in enumerate(subfonts):
    fo = new_font_offs[idx]
    struct.pack_into('>IHHHH', out_buf, fo, sfnt, len(entries), sr, es, rs)
    for j, (t_tag, _, old_off, old_len) in enumerate(entries):
        noff, nlen, csum = new_table_loc[(old_off, old_len)]
        struct.pack_into('>4sIII', out_buf, fo + 12 + j * 16, t_tag, csum, noff, nlen)

head_new_off = new_table_loc[head_key][0]
adj = (0xB1B0AFBA - calc_checksum(bytes(out_buf))) & 0xFFFFFFFF
struct.pack_into('>I', out_buf, head_new_off + 8, adj)

with open(DST, 'wb') as f:
    f.write(out_buf)

print(f'Wrote {DST}: {len(out_buf)} bytes')
print(f'Adjusted {len(changes_log)} punctuation glyphs:')
for c, gid, msg in changes_log:
    print(f'  {c} (gid {gid}): {msg}')
