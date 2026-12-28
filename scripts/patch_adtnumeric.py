import struct

import sys
APPLE_TTC = '/System/Library/Fonts/ADTNumeric.ttc'
SFUI_TTF = sys.argv[1] if len(sys.argv) > 1 else 'SFUI.ttf'
DST = sys.argv[2] if len(sys.argv) > 2 else 'ADTNumeric.ttc'

# Map cp -> src gid in ~/Desktop/SFUI.ttf
SRC_GIDS = {
    ord('0'): 17, ord('1'): 18, ord('2'): 19, ord('3'): 20, ord('4'): 21,
    ord('5'): 22, ord('6'): 23, ord('7'): 24, ord('8'): 25, ord('9'): 26,
    ord(':'): 27,
}

def calc_checksum(buf):
    pad = (4 - (len(buf) % 4)) % 4
    if pad: buf = buf + b'\x00' * pad
    return sum(w for (w,) in struct.iter_unpack('>I', buf)) & 0xFFFFFFFF

def read_cmap_targets(cmap_d, targets):
    _, num = struct.unpack('>HH', cmap_d[:4])
    best = None
    for i in range(num):
        pid, eid, so = struct.unpack('>HHI', cmap_d[4+i*8:12+i*8])
        if (pid, eid) == (3, 10): best = so; break
        if (pid, eid) in ((3, 1), (0, 3), (0, 4)) and best is None: best = so
    fmt = struct.unpack('>H', cmap_d[best:best+2])[0]
    out = {}
    if fmt == 4:
        sc2 = struct.unpack('>H', cmap_d[best+6:best+8])[0]; scnt = sc2 // 2
        ec = struct.unpack(f'>{scnt}H', cmap_d[best+14:best+14+2*scnt])
        stc = struct.unpack(f'>{scnt}H', cmap_d[best+16+2*scnt:best+16+4*scnt])
        idl = struct.unpack(f'>{scnt}h', cmap_d[best+16+4*scnt:best+16+6*scnt])
        irp = best + 16 + 6*scnt
        iro = struct.unpack(f'>{scnt}H', cmap_d[irp:irp+2*scnt])
        for cp in targets:
            for si in range(scnt):
                if stc[si] <= cp <= ec[si]:
                    if iro[si] == 0: gid = (cp + idl[si]) & 0xFFFF
                    else:
                        gid = struct.unpack('>H', cmap_d[irp+2*si+iro[si]+2*(cp-stc[si]):irp+2*si+iro[si]+2*(cp-stc[si])+2])[0]
                        if gid: gid = (gid + idl[si]) & 0xFFFF
                    if gid: out[cp] = gid
                    break
    elif fmt == 12:
        ng = struct.unpack('>I', cmap_d[best+12:best+16])[0]
        tset = set(targets)
        for gi in range(ng):
            sc, ec, sg = struct.unpack('>III', cmap_d[best+16+gi*12:best+28+gi*12])
            for cp in list(tset):
                if sc <= cp <= ec:
                    out[cp] = sg + (cp - sc); tset.discard(cp)
    return out

def zero_gvar_glyphs(gvar_d, zero_gids):
    maj, min_, axisC, sharedTupleC, sharedTuplesOff, glyphC, flags, dataOff = struct.unpack('>HHHHIHHI', gvar_d[:20])
    assert maj == 1 and min_ == 0
    is_long = bool(flags & 1)
    if is_long:
        raw_offs = list(struct.unpack(f'>{glyphC+1}I', gvar_d[20:20+4*(glyphC+1)]))
    else:
        raw_offs = [x * 2 for x in struct.unpack(f'>{glyphC+1}H', gvar_d[20:20+2*(glyphC+1)])]

    # Collect per-glyph variation slices (relative to dataOff)
    slices = []
    for gid in range(glyphC):
        if gid in zero_gids:
            slices.append(b'')
        else:
            s1, s2 = raw_offs[gid], raw_offs[gid+1]
            slices.append(gvar_d[dataOff+s1 : dataOff+s2])

    # Keep header + offset table + sharedTuples intact, rebuild data section
    hdr_offs_len = 20 + (4 if is_long else 2) * (glyphC + 1)
    middle = gvar_d[hdr_offs_len:dataOff]
    new_data = bytearray()
    new_offs = []
    for sl in slices:
        new_offs.append(len(new_data))
        new_data.extend(sl)
        if not is_long and (len(new_data) % 2):
            new_data.append(0)
    new_offs.append(len(new_data))

    if not is_long:
        enc_offs = struct.pack(f'>{glyphC+1}H', *(x // 2 for x in new_offs))
    else:
        enc_offs = struct.pack(f'>{glyphC+1}I', *new_offs)

    out_hdr = struct.pack('>HHHHIHHI', maj, min_, axisC, sharedTupleC, sharedTuplesOff, glyphC, flags, dataOff)
    return out_hdr + enc_offs + middle + bytes(new_data)

# Load SFUI.ttf replacement glyphs
with open(SFUI_TTF, 'rb') as f:
    sf = f.read()
_, s_nt = struct.unpack('>IH', sf[:6])
st = {struct.unpack('>4sIII', sf[12+i*16:28+i*16])[0]: struct.unpack('>4sIII', sf[12+i*16:28+i*16])[2:] for i in range(s_nt)}
s_ng = struct.unpack('>H', sf[st[b'maxp'][0]+4:st[b'maxp'][0]+6])[0]
s_loca = struct.unpack(f'>{s_ng+1}I', sf[st[b'loca'][0]:st[b'loca'][0]+st[b'loca'][1]])
s_glyf = sf[st[b'glyf'][0]:st[b'glyf'][0]+st[b'glyf'][1]]
s_hmtx = sf[st[b'hmtx'][0]:st[b'hmtx'][0]+st[b'hmtx'][1]]

repl_by_cp = {}
for cp, sg in SRC_GIDS.items():
    o1, o2 = s_loca[sg], s_loca[sg+1]
    raw = s_glyf[o1:o2]
    aw, lsb = struct.unpack('>Hh', s_hmtx[sg*4:sg*4+4])
    repl_by_cp[cp] = (raw, aw, lsb)

# Parse Apple ADTNumeric.ttc
with open(APPLE_TTC, 'rb') as f:
    ad = f.read()
tag, maj, min_, nf = struct.unpack('>4sHHI', ad[:12])
assert tag == b'ttcf'
font_offs = list(struct.unpack(f'>{nf}I', ad[12:12+4*nf]))

unique_tables = {}
subfonts = []
for fo in font_offs:
    sfnt, nt, sr, es, rs = struct.unpack('>IHHHH', ad[fo:fo+12])
    entries = []
    for i in range(nt):
        tt, cs, off, l = struct.unpack('>4sIII', ad[fo+12+i*16:fo+28+i*16])
        entries.append((tt, cs, off, l))
        if (off, l) not in unique_tables:
            unique_tables[(off, l)] = ad[off:off+l]
    subfonts.append((sfnt, sr, es, rs, entries))

updated_tables = dict(unique_tables)

# Patch each of the 12 subfonts
for idx, (sfnt, sr, es, rs, entries) in enumerate(subfonts):
    tmap = {tt: (off, l) for tt, _, off, l in entries}
    cmap_d = unique_tables[tmap[b'cmap']]
    cp_to_gid = read_cmap_targets(cmap_d, SRC_GIDS.keys())
    gid_to_repl = {gid: repl_by_cp[cp] for cp, gid in cp_to_gid.items()}

    head_b = bytearray(unique_tables[tmap[b'head']])
    loc_fmt = struct.unpack('>h', head_b[50:52])[0]
    ng = struct.unpack('>H', unique_tables[tmap[b'maxp']][4:6])[0]
    nhm = struct.unpack('>H', unique_tables[tmap[b'hhea']][34:36])[0]
    old_loca = unique_tables[tmap[b'loca']]
    old_glyf = unique_tables[tmap[b'glyf']]
    hmtx_b = bytearray(unique_tables[tmap[b'hmtx']])
    locas = [x*2 for x in struct.unpack(f'>{ng+1}H', old_loca)] if loc_fmt == 0 else list(struct.unpack(f'>{ng+1}I', old_loca))

    new_glyf = bytearray()
    new_locas = []
    gxMin = gyMin = 32767
    gxMax = gyMax = -32768
    adv_max = 0; min_lsb = 32767; min_rsb = 32767; x_max_ext = -32768

    for gid in range(ng):
        new_locas.append(len(new_glyf))
        if gid in gid_to_repl:
            raw, aw, lsb = gid_to_repl[gid]
            if gid < nhm:
                struct.pack_into('>Hh', hmtx_b, gid*4, aw, lsb)
        else:
            raw = old_glyf[locas[gid]:locas[gid+1]]
            aw, lsb = struct.unpack('>Hh', hmtx_b[min(gid, nhm-1)*4:min(gid, nhm-1)*4+4])
        if raw:
            _, x1, y1, x2, y2 = struct.unpack('>hhhhh', raw[:10])
            gxMin = min(gxMin, x1); gyMin = min(gyMin, y1)
            gxMax = max(gxMax, x2); gyMax = max(gyMax, y2)
            adv_max = max(adv_max, aw)
            min_lsb = min(min_lsb, lsb)
            gw = x2 - x1
            min_rsb = min(min_rsb, aw - lsb - gw)
            x_max_ext = max(x_max_ext, lsb + gw)
            new_glyf.extend(raw)
            if len(new_glyf) % 4: new_glyf.extend(b'\x00' * (4 - len(new_glyf) % 4))
    new_locas.append(len(new_glyf))

    # Write loca as long format 1 (always safe for variable glyf sizes)
    new_loca = struct.pack(f'>{ng+1}I', *new_locas)
    struct.pack_into('>I', head_b, 8, 0)
    struct.pack_into('>hhhh', head_b, 36, gxMin, gyMin, gxMax, gyMax)
    struct.pack_into('>h', head_b, 50, 1)  # indexToLocFormat = 1

    hhea_b = bytearray(unique_tables[tmap[b'hhea']])
    asc, desc, lg = struct.unpack('>hhh', hhea_b[4:10])
    struct.pack_into('>hhhHhhh', hhea_b, 4, asc, desc, lg, adv_max, min_lsb, min_rsb, x_max_ext)

    # Recompute maxp.maxPoints & maxContours so CoreText never drops higher-point glyphs
    maxp_b = bytearray(unique_tables[tmap[b'maxp']])
    cur_maxP, cur_maxC = struct.unpack('>HH', maxp_b[6:10])
    actP, actC = cur_maxP, cur_maxC
    for gid in range(ng):
        o1, o2 = new_locas[gid], new_locas[gid+1]
        if o1 == o2: continue
        nc = struct.unpack('>h', new_glyf[o1:o1+2])[0]
        if nc > 0:
            last_pt = struct.unpack('>H', new_glyf[o1+10+(nc-1)*2:o1+12+(nc-1)*2])[0] + 1
            actP = max(actP, last_pt)
            actC = max(actC, nc)
    struct.pack_into('>HH', maxp_b, 6, actP, actC)

    new_gvar = zero_gvar_glyphs(unique_tables[tmap[b'gvar']], set(gid_to_repl.keys()))

    updated_tables[tmap[b'glyf']] = bytes(new_glyf)
    updated_tables[tmap[b'loca']] = new_loca
    updated_tables[tmap[b'head']] = bytes(head_b)
    updated_tables[tmap[b'hhea']] = bytes(hhea_b)
    updated_tables[tmap[b'hmtx']] = bytes(hmtx_b)
    updated_tables[tmap[b'maxp']] = bytes(maxp_b)
    updated_tables[tmap[b'gvar']] = new_gvar
    print(f'Patched subfont[{idx:2d}]: replaced {len(gid_to_repl)} glyphs (gids={sorted(gid_to_repl.keys())}), gvar {len(unique_tables[tmap[b"gvar"]])}->{len(new_gvar)}B')

# Rebuild TTC preserving original TTC v2.0 header structure
ttc_hdr_len = 12 + 4 * nf
extra_hdr = b'\x00' * (font_offs[0] - ttc_hdr_len)
dir_cursor = ttc_hdr_len + len(extra_hdr)
new_font_offs = []
for sfnt, sr, es, rs, entries in subfonts:
    new_font_offs.append(dir_cursor)
    dir_cursor += 12 + 16 * len(entries)

out = bytearray(struct.pack('>4sHHI', b'ttcf', maj, min_, nf))
out.extend(struct.pack(f'>{nf}I', *new_font_offs))
out.extend(extra_hdr)
out.extend(b'\x00' * (dir_cursor - len(out)))

new_loc = {}
for k in sorted(updated_tables.keys(), key=lambda x: x[0]):
    td = updated_tables[k]
    if len(out) % 4: out.extend(b'\x00' * (4 - len(out) % 4))
    new_loc[k] = (len(out), len(td), calc_checksum(td))
    out.extend(td)

for idx, (sfnt, sr, es, rs, entries) in enumerate(subfonts):
    fo = new_font_offs[idx]
    struct.pack_into('>IHHHH', out, fo, sfnt, len(entries), sr, es, rs)
    for j, (tt, _, off, l) in enumerate(entries):
        noff, nlen, csum = new_loc[(off, l)]
        struct.pack_into('>4sIII', out, fo + 12 + j*16, tt, csum, noff, nlen)

# Update head[0].checkSumAdjustment
h0_off = new_loc[dict((tt, (off, l)) for tt, _, off, l in subfonts[0][4])[b'head']][0]
adj = (0xB1B0AFBA - calc_checksum(bytes(out))) & 0xFFFFFFFF
struct.pack_into('>I', out, h0_off + 8, adj)

with open(DST, 'wb') as f:
    f.write(out)
print(f'Wrote {DST}: {len(out):,} bytes ({len(out)/1024/1024:.2f} MB), checksum OK:', calc_checksum(bytes(out)) == 0xB1B0AFBA)