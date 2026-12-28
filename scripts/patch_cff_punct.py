import struct

import sys
SRC = sys.argv[1] if len(sys.argv) > 1 else 'PingFangUI.ttc'

# Note: input should be the unpatched original GenSenRounded2 PingFangUI.ttc!
# Verify source GPOS has 6 lookups (original unpatched)
SPECS_TIGHT_CN = [
    # (char, gid, dx, dy, new_aw)  -- Mainland bottom-left + clean natural spacing!
    ('，', 37266, -304, -300, 477),
    ('。', 37264, -251, -265, 584),
    ('、', 37263, -272, -275, 537),
    ('；', 33672, -295,    0, 487),
    ('：', 33671, -304,    0, 452),
    ('！', 33646, -316,    0, 428),
    ('？', 33676, -178,    0, 720),
    ('（', 33653, -555,    0, 445),
    ('《', 1250,  -397,    0, 603),
    ('【', 1256,  -526,    0, 474),
    ('「', 1252,  -510,    0, 490),
    ('『', 1254,  -459,    0, 541),
    ('〈', 1248,  -460,    0, 540),
    ('〔', 1260,  -572,    0, 428),
    ('）', 33654,    0,    0, 445),
    ('》', 1251,     0,    0, 602),
    ('】', 1257,     0,    0, 474),
    ('」', 1253,     0,    0, 490),
    ('』', 1255,     0,    0, 541),
    ('〉', 1249,     0,    0, 540),
    ('〕', 1261,     0,    0, 428),
]

SPECS_WIDE_CN = [
    # Mainland bottom-left + original fullwidth 1000 spacing
    ('，', 37266, -304, -300, 1000),
    ('。', 37264, -251, -265, 1000),
    ('、', 37263, -272, -275, 1000),
    ('；', 33672, -295,    0, 1000),
    ('：', 33671, -304,    0, 1000),
    ('！', 33646, -316,    0, 1000),
    ('？', 33676, -178,    0, 1000),
]

def calc_checksum(buf):
    pad = (4 - (len(buf) % 4)) % 4
    if pad: buf = buf + b'\x00' * pad
    return sum(w for (w,) in struct.iter_unpack('>I', buf)) & 0xFFFFFFFF

def encode_cff_int(v):
    if -107 <= v <= 107:
        return bytes([v + 139])
    elif 108 <= v <= 1131:
        v -= 108
        return bytes([(v >> 8) + 247, v & 0xFF])
    elif -1131 <= v <= -108:
        v = -v - 108
        return bytes([(v >> 8) + 251, v & 0xFF])
    else:
        return struct.pack('>bh', 28, v)

def parse_first_rmoveto(cs):
    # Parse leading integers until rmoveto(21); return (x0, y0, byte_end_of_rmoveto)
    i = 0; nums = []
    while i < len(cs):
        b = cs[i]
        if b == 21:
            assert len(nums) >= 2, f'Unexpected rmoveto stack: {nums}'
            return nums[-2], nums[-1], i + 1, nums[:-2]
        elif b == 28:
            nums.append(struct.unpack('>h', cs[i+1:i+3])[0]); i += 3
        elif 32 <= b <= 246:
            nums.append(b - 139); i += 1
        elif 247 <= b <= 250:
            nums.append((b - 247) * 256 + cs[i+1] + 108); i += 2
        elif 251 <= b <= 254:
            nums.append(-(b - 251) * 256 - cs[i+1] - 108); i += 2
        else:
            raise ValueError(f'Unexpected leading opcode {b} before rmoveto')
    raise ValueError('No rmoveto found')

def read_index(data, pos):
    cnt = struct.unpack('>H', data[pos:pos+2])[0]
    if cnt == 0: return [], pos + 2
    os_ = data[pos+2]
    p = pos + 3
    offs = [int.from_bytes(data[p+i*os_:p+(i+1)*os_], 'big') for i in range(cnt + 1)]
    base = p + (cnt + 1) * os_ - 1
    items = [data[base+offs[i]:base+offs[i+1]] for i in range(cnt)]
    return items, base + offs[-1]

def build_index(items):
    cnt = len(items)
    total = sum(len(x) for x in items) + 1
    if total < 256: os_ = 1
    elif total < 65536: os_ = 2
    elif total < 16777216: os_ = 3
    else: os_ = 4
    out = bytearray(struct.pack('>HB', cnt, os_))
    cur = 1
    for x in items:
        out.extend(cur.to_bytes(os_, 'big'))
        cur += len(x)
    out.extend(cur.to_bytes(os_, 'big'))
    for x in items:
        out.extend(x)
    return bytes(out)

def patch_cff_and_hmtx(cff_orig, hmtx_orig, specs, nhm):
    cff = bytearray(cff_orig)
    hmtx = bytearray(hmtx_orig)

    # Locate TopDICT
    _, p_name_end = read_index(cff, cff[2])
    td_items, _ = read_index(cff, p_name_end)
    td = bytearray(td_items[0])

    # Parse TopDICT i4 operands for CharStrings (17) and FDArray (12, 36)
    cs_off = None; fda_off = None; fda_val_pos = None
    i = 0; stack = []
    while i < len(td):
        b = td[i]
        if b <= 21:
            op = b; sz = 1
            if b == 12: op = (12, td[i+1]); sz = 2
            if op == 17:
                cs_off = stack[-1][2]
            elif op == (12, 36):
                assert stack[-1][0] == 'i4'
                fda_val_pos = stack[-1][1] + 1
                fda_off = stack[-1][2]
            stack.clear(); i += sz
        elif b == 28: stack.append(('i2', i, struct.unpack('>h', td[i+1:i+3])[0])); i += 3
        elif b == 29: stack.append(('i4', i, struct.unpack('>i', td[i+1:i+5])[0])); i += 5
        elif b == 30:
            j = i + 1
            while True:
                nb = td[j]; j += 1
                if (nb & 0x0F) == 0x0F or (nb >> 4) == 0x0F: break
            stack.append(('flt', i, 0)); i = j
        elif 32 <= b <= 246: stack.append(('i1', i, b-139)); i += 1
        elif 247 <= b <= 250: stack.append(('i2p', i, (b-247)*256+td[i+1]+108)); i += 2
        elif 251 <= b <= 254: stack.append(('i2n', i, -(b-251)*256-td[i+1]-108)); i += 2

    assert cs_off is not None and fda_off is not None
    cs_items, cs_end = read_index(cff, cs_off)
    assert cs_end == fda_off, f'Expected FDArray right after CharStrings: cs_end={cs_end}, fda_off={fda_off}'

    # Verify Private DICT offset inside FDArray[0] (adjust if sitting right after FDArray)
    fd_items, fd_end = read_index(cff, fda_off)
    priv_tail = cff[fd_end:]
    fd0 = bytearray(fd_items[0])

    # Patch target charstrings & hmtx
    for ch, gid, dx, dy, new_aw in specs:
        if dx != 0 or dy != 0:
            cs = cs_items[gid]
            x0, y0, end_pos, prefix_nums = parse_first_rmoveto(cs)
            new_prefix = b''.join(encode_cff_int(v) for v in prefix_nums)
            new_cs = new_prefix + encode_cff_int(x0 + dx) + encode_cff_int(y0 + dy) + bytes([21]) + cs[end_pos:]
            cs_items[gid] = new_cs
        if gid < nhm:
            old_aw, old_lsb = struct.unpack('>Hh', hmtx[gid*4:gid*4+4])
            struct.pack_into('>Hh', hmtx, gid*4, new_aw, old_lsb + dx)

    new_cs_idx = build_index(cs_items)
    delta = len(new_cs_idx) - (cs_end - cs_off)

    # Check if FDArray[0] has Private DICT (op 18) with offset >= cs_end
    j = 0; st2 = []; priv_pos = None
    while j < len(fd0):
        b = fd0[j]
        if b <= 21:
            op = b; sz = 1
            if b == 12: op = (12, fd0[j+1]); sz = 2
            if op == 18 and len(st2) >= 2 and st2[-1][2] >= cs_end:
                priv_pos = st2[-1]
            st2.clear(); j += sz
        elif b == 28: st2.append(('i2', j, struct.unpack('>h', fd0[j+1:j+3])[0])); j += 3
        elif b == 29: st2.append(('i4', j, struct.unpack('>i', fd0[j+1:j+5])[0])); j += 5
        elif 32 <= b <= 246: st2.append(('i1', j, b-139)); j += 1
        elif 247 <= b <= 250: st2.append(('i2p', j, (b-247)*256+fd0[j+1]+108)); j += 2
        elif 251 <= b <= 254: st2.append(('i2n', j, -(b-251)*256-fd0[j+1]-108)); j += 2
    # Shift Private offset if present and >= cs_end
    if priv_pos is not None:
        kind, idx_b, old_val = priv_pos
        new_val = old_val + delta
        if kind == 'i4':
            struct.pack_into('>i', fd0, idx_b + 1, new_val)
            fd_items[0] = bytes(fd0)
            new_fd_idx = build_index(fd_items)
            assert len(new_fd_idx) == (fd_end - fda_off)
        else:
            raise ValueError(f'Unexpected Private offset encoding: {priv_pos}')
    else:
        new_fd_idx = cff[fda_off:fd_end]

    # Update FDArray offset in TopDICT (exact i4 replacement, no TopDICT size change!)
    struct.pack_into('>i', td, fda_val_pos, fda_off + delta)
    new_td_idx = build_index([bytes(td)])
    assert len(new_td_idx) == (read_index(cff, p_name_end)[1] - p_name_end)

    # Rebuild full CFF
    new_cff = bytearray(cff[:p_name_end])
    new_cff.extend(new_td_idx)
    new_cff.extend(cff[read_index(cff, p_name_end)[1]:cs_off])
    new_cff.extend(new_cs_idx)
    new_cff.extend(new_fd_idx)
    new_cff.extend(priv_tail)

    return bytes(new_cff), bytes(hmtx), delta

def build_variant(dst, specs):
    with open(SRC, 'rb') as f: src = f.read()
    tag, maj, min_, nf = struct.unpack('>4sHHI', src[:12])
    font_offs = list(struct.unpack(f'>{nf}I', src[12:12+4*nf]))
    unique_tables, subfonts = {}, []
    for fo in font_offs:
        sfnt, nt, sr, es, rs = struct.unpack('>IHHHH', src[fo:fo+12])
        entries = []
        for i in range(nt):
            tt, cs, off, l = struct.unpack('>4sIII', src[fo+12+i*16:fo+28+i*16])
            entries.append((tt, cs, off, l))
            if (off, l) not in unique_tables: unique_tables[(off, l)] = src[off:off+l]
        subfonts.append((sfnt, sr, es, rs, entries))

    t0 = {tt: (off, l) for tt, _, off, l in subfonts[0][4]}
    cff_key, hmtx_key, hhea_key, head_key = t0[b'CFF '], t0[b'hmtx'], t0[b'hhea'], t0[b'head']
    nhm = struct.unpack('>H', unique_tables[hhea_key][34:36])[0]

    new_cff, new_hmtx, delta = patch_cff_and_hmtx(unique_tables[cff_key], unique_tables[hmtx_key], specs, nhm)
    updated = dict(unique_tables)
    updated[cff_key] = new_cff
    updated[hmtx_key] = new_hmtx
    head_b = bytearray(unique_tables[head_key]); struct.pack_into('>I', head_b, 8, 0)
    updated[head_key] = bytes(head_b)

    ttc_hdr_len = 12 + 4 * nf
    extra_hdr = b'\x00' * (font_offs[0] - ttc_hdr_len)
    dir_cursor = ttc_hdr_len + len(extra_hdr)
    new_font_offs = []
    for sfnt, sr, es, rs, entries in subfonts:
        new_font_offs.append(dir_cursor); dir_cursor += 12 + 16 * len(entries)
    out = bytearray(struct.pack('>4sHHI', b'ttcf', maj, min_, nf))
    out.extend(struct.pack(f'>{nf}I', *new_font_offs)); out.extend(extra_hdr)
    out.extend(b'\x00' * (dir_cursor - len(out)))
    new_loc = {}
    for k in sorted(updated.keys(), key=lambda x: x[0]):
        td = updated[k]
        if len(out) % 4: out.extend(b'\x00' * (4 - len(out) % 4))
        new_loc[k] = (len(out), len(td), calc_checksum(td)); out.extend(td)
    for idx, (sfnt, sr, es, rs, entries) in enumerate(subfonts):
        fo = new_font_offs[idx]
        struct.pack_into('>IHHHH', out, fo, sfnt, len(entries), sr, es, rs)
        for j, (tt, _, off, l) in enumerate(entries):
            noff, nlen, csum = new_loc[(off, l)]
            struct.pack_into('>4sIII', out, fo + 12 + j*16, tt, csum, noff, nlen)
    adj = (0xB1B0AFBA - calc_checksum(bytes(out))) & 0xFFFFFFFF
    struct.pack_into('>I', out, new_loc[head_key][0] + 8, adj)
    with open(dst, 'wb') as f: f.write(out)
    print(f'Wrote {dst}: {len(out):,} bytes (CFF delta={delta:+d}), checksum OK:', calc_checksum(bytes(out)) == 0xB1B0AFBA)

SPECS_MID_CN = [
    ('，', 37266, -304, -300, 760),
    ('。', 37264, -251, -265, 800),
    ('、', 37263, -272, -275, 760),
    ('；', 33672, -295,    0, 760),
    ('：', 33671, -304,    0, 760),
    ('！', 33646, -316,    0, 760),
    ('？', 33676, -178,    0, 840),
    ('（', 33653, -345,    0, 655),
    ('《', 1250,  -257,    0, 743),
    ('【', 1256,  -336,    0, 664),
    ('「', 1252,  -330,    0, 670),
    ('『', 1254,  -299,    0, 701),
    ('〈', 1248,  -300,    0, 700),
    ('〔', 1260,  -362,    0, 638),
    ('）', 33654,    0,    0, 655),
    ('》', 1251,     0,    0, 742),
    ('】', 1257,     0,    0, 664),
    ('」', 1253,     0,    0, 670),
    ('』', 1255,     0,    0, 701),
    ('〉', 1249,     0,    0, 700),
    ('〕', 1261,     0,    0, 638),
]

if __name__ == '__main__':
    mode = sys.argv[2] if len(sys.argv) > 2 else 'mid'
    dst = sys.argv[3] if len(sys.argv) > 3 else f'PingFangUI-{mode}-cn.ttc'
    presets = {'wide': SPECS_WIDE_CN, 'mid': SPECS_MID_CN, 'tight': SPECS_TIGHT_CN}
    build_variant(dst, presets[mode])