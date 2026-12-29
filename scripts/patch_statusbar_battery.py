#!/usr/bin/env python3
"""
Patch Apple's original iOS 27 SFProRoundedStatusBar.ttf using glyphs (0-9, +)
from a custom UPM=2048 TrueType SFUI.ttf, preserving all 23 Apple system tables
(name, fvar, STAT, HVAR, MVAR, VVAR, GDEF, GPOS, GSUB, meta, post, OS/2, cmap,
trak, vhea, vmtx, ...) and clearing gvar deltas only for the replaced glyphs.

Usage:
  python3 scripts/patch_statusbar_battery.py SFUI.ttf SFProRoundedStatusBar.ttf [orig_SFProRoundedStatusBar.ttf]

If the 3rd argument is omitted on macOS, the script searches mounted Xcode
iOS 27 Simulator runtimes automatically.
"""
import glob
import os
import struct
import sys

TARGET_CODEPOINTS = [ord(c) for c in "0123456789+"]


def find_simulator_template():
    patterns = [
        "/private/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime*/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27*.simruntime/Contents/Resources/RuntimeRoot/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf",
        "/Library/Developer/CoreSimulator/Volumes/iOS_*/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27*.simruntime/Contents/Resources/RuntimeRoot/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf",
    ]
    for pat in patterns:
        matches = sorted(glob.glob(pat))
        if matches:
            return matches[-1]
    return None


def calc_checksum(buf: bytes) -> int:
    pad = (4 - (len(buf) % 4)) % 4
    if pad:
        buf += b"\x00" * pad
    return sum(w for (w,) in struct.iter_unpack(">I", buf)) & 0xFFFFFFFF


def parse_ttf_tables(data: bytes):
    sfnt, num_tables, sr, es, rs = struct.unpack_from(">IHHHH", data, 0)
    if sfnt not in (0x00010000, 0x74727565):
        raise ValueError(f"Expected TrueType TTF (0x00010000/true), got {hex(sfnt)}")
    tables = {}
    for i in range(num_tables):
        tag, csum, off, length = struct.unpack_from(">4sIII", data, 12 + i * 16)
        tables[tag] = data[off : off + length]
    return sfnt, tables


def read_cmap(cmap_d: bytes) -> dict:
    _, num = struct.unpack_from(">HH", cmap_d, 0)
    best_off = None
    best_prio = -1
    for i in range(num):
        pid, eid, so = struct.unpack_from(">HHI", cmap_d, 4 + i * 8)
        prio = {(3, 10): 4, (0, 4): 3, (3, 1): 2, (0, 3): 1}.get((pid, eid), 0)
        if prio > best_prio:
            best_prio = prio
            best_off = so
    if best_off is None:
        raise ValueError("No Unicode cmap subtable found")
    fmt = struct.unpack_from(">H", cmap_d, best_off)[0]
    out = {}
    if fmt == 4:
        seg_cnt = struct.unpack_from(">H", cmap_d, best_off + 6)[0] // 2
        ec = struct.unpack_from(f">{seg_cnt}H", cmap_d, best_off + 14)
        sc = struct.unpack_from(f">{seg_cnt}H", cmap_d, best_off + 16 + 2 * seg_cnt)
        idl = struct.unpack_from(f">{seg_cnt}h", cmap_d, best_off + 16 + 4 * seg_cnt)
        irp = best_off + 16 + 6 * seg_cnt
        iro = struct.unpack_from(f">{seg_cnt}H", cmap_d, irp)
        for si in range(seg_cnt):
            if sc[si] == 0xFFFF:
                break
            for cp in range(sc[si], ec[si] + 1):
                if iro[si] == 0:
                    gid = (cp + idl[si]) & 0xFFFF
                else:
                    gid = struct.unpack_from(
                        ">H", cmap_d, irp + 2 * si + iro[si] + 2 * (cp - sc[si])
                    )[0]
                    if gid:
                        gid = (gid + idl[si]) & 0xFFFF
                if gid:
                    out[cp] = gid
    elif fmt == 12:
        ng = struct.unpack_from(">I", cmap_d, best_off + 12)[0]
        for gi in range(ng):
            sc, ec, sg = struct.unpack_from(">III", cmap_d, best_off + 16 + gi * 12)
            for cp in range(sc, ec + 1):
                out[cp] = sg + (cp - sc)
    else:
        raise ValueError(f"Unsupported cmap format {fmt}")
    return out


def extract_glyphs(data: bytes):
    _, tables = parse_ttf_tables(data)
    head = tables[b"head"]
    upm = struct.unpack_from(">H", head, 18)[0]
    loc_fmt = struct.unpack_from(">h", head, 50)[0]
    ng = struct.unpack_from(">H", tables[b"maxp"], 4)[0]
    nhm = struct.unpack_from(">H", tables[b"hhea"], 34)[0]
    loca_d = tables[b"loca"]
    glyf_d = tables[b"glyf"]
    hmtx_d = tables[b"hmtx"]
    cmap = read_cmap(tables[b"cmap"])

    if loc_fmt == 0:
        loca = [x * 2 for x in struct.unpack_from(f">{ng + 1}H", loca_d, 0)]
    else:
        loca = list(struct.unpack_from(f">{ng + 1}I", loca_d, 0))

    def get_glyph(gid: int):
        raw = glyf_d[loca[gid] : loca[gid + 1]]
        if gid < nhm:
            aw, lsb = struct.unpack_from(">Hh", hmtx_d, gid * 4)
        else:
            aw = struct.unpack_from(">H", hmtx_d, (nhm - 1) * 4)[0]
            lsb = struct.unpack_from(">h", hmtx_d, nhm * 4 + (gid - nhm) * 2)[0]
        return raw, aw, lsb

    return upm, cmap, get_glyph


def zero_gvar_glyphs(gvar_d: bytes, zero_gids: set) -> bytes:
    maj, min_, axisC, stC, stOff, gC, flags, dOff = struct.unpack_from(">HHHHIHHI", gvar_d, 0)
    if maj != 1 or min_ != 0:
        raise ValueError(f"Unsupported gvar version {maj}.{min_}")
    is_long = bool(flags & 1)
    if is_long:
        raw_offs = list(struct.unpack_from(f">{gC + 1}I", gvar_d, 20))
    else:
        raw_offs = [x * 2 for x in struct.unpack_from(f">{gC + 1}H", gvar_d, 20)]

    slices = []
    for gid in range(gC):
        if gid in zero_gids:
            slices.append(b"")
        else:
            slices.append(gvar_d[dOff + raw_offs[gid] : dOff + raw_offs[gid + 1]])

    hdr_offs_len = 20 + (4 if is_long else 2) * (gC + 1)
    middle = gvar_d[hdr_offs_len:dOff]
    new_data = bytearray()
    new_offs = []
    for sl in slices:
        new_offs.append(len(new_data))
        new_data.extend(sl)
        if not is_long and (len(new_data) % 2):
            new_data.append(0)
    new_offs.append(len(new_data))

    if not is_long:
        if new_offs[-1] > 0x1FFFE:
            raise ValueError("gvar short offset overflow")
        enc_offs = struct.pack(f">{gC + 1}H", *(x // 2 for x in new_offs))
    else:
        enc_offs = struct.pack(f">{gC + 1}I", *new_offs)

    hdr = struct.pack(">HHHHIHHI", maj, min_, axisC, stC, stOff, gC, flags, dOff)
    return hdr + enc_offs + middle + bytes(new_data)


def patch_font(src_sfui_path: str, orig_path: str, dst_path: str):
    with open(src_sfui_path, "rb") as f:
        src_data = f.read()
    with open(orig_path, "rb") as f:
        orig_data = f.read()

    src_upm, src_cmap, src_get = extract_glyphs(src_data)
    sfnt, tables = parse_ttf_tables(orig_data)

    head_b = bytearray(tables[b"head"])
    dst_upm = struct.unpack_from(">H", head_b, 18)[0]
    if src_upm != dst_upm:
        raise ValueError(f"UPM mismatch: source={src_upm}, target={dst_upm} (expected 2048)")

    loc_fmt = struct.unpack_from(">h", head_b, 50)[0]
    ng = struct.unpack_from(">H", tables[b"maxp"], 4)[0]
    nhm = struct.unpack_from(">H", tables[b"hhea"], 34)[0]
    dst_cmap = read_cmap(tables[b"cmap"])

    old_loca = tables[b"loca"]
    old_glyf = tables[b"glyf"]
    hmtx_b = bytearray(tables[b"hmtx"])
    locas = (
        [x * 2 for x in struct.unpack_from(f">{ng + 1}H", old_loca, 0)]
        if loc_fmt == 0
        else list(struct.unpack_from(f">{ng + 1}I", old_loca, 0))
    )

    gid_to_repl = {}
    replaced_chars = []
    for cp in TARGET_CODEPOINTS:
        if cp in dst_cmap and cp in src_cmap:
            raw, aw, lsb = src_get(src_cmap[cp])
            if not raw:
                continue
            nc = struct.unpack_from(">h", raw, 0)[0]
            if nc < 0:
                raise ValueError(f"Source glyph for U+{cp:04X} is composite (unsupported)")
            dst_gid = dst_cmap[cp]
            gid_to_repl[dst_gid] = (raw, aw, lsb)
            replaced_chars.append(f"{chr(cp)}(GID {dst_gid})")

    if not gid_to_repl:
        raise RuntimeError("No matching battery glyphs (0-9, +) found to replace")

    new_glyf = bytearray()
    new_locas = []
    gxMin = gyMin = 32767
    gxMax = gyMax = -32768
    adv_max = 0
    min_lsb = 32767
    min_rsb = 32767
    x_max_ext = -32768

    for gid in range(ng):
        new_locas.append(len(new_glyf))
        if gid in gid_to_repl:
            raw, aw, lsb = gid_to_repl[gid]
            if gid < nhm:
                struct.pack_into(">Hh", hmtx_b, gid * 4, aw, lsb)
        else:
            raw = old_glyf[locas[gid] : locas[gid + 1]]
            aw, lsb = struct.unpack_from(">Hh", hmtx_b, min(gid, nhm - 1) * 4)
        if raw:
            _, x1, y1, x2, y2 = struct.unpack_from(">hhhhh", raw, 0)
            gxMin = min(gxMin, x1)
            gyMin = min(gyMin, y1)
            gxMax = max(gxMax, x2)
            gyMax = max(gyMax, y2)
            adv_max = max(adv_max, aw)
            min_lsb = min(min_lsb, lsb)
            gw = x2 - x1
            min_rsb = min(min_rsb, aw - lsb - gw)
            x_max_ext = max(x_max_ext, lsb + gw)
            new_glyf.extend(raw)
            if len(new_glyf) % 4:
                new_glyf.extend(b"\x00" * (4 - len(new_glyf) % 4))
    new_locas.append(len(new_glyf))

    if new_locas[-1] <= 0x1FFFE and all((x % 2) == 0 for x in new_locas):
        new_loca = struct.pack(f">{ng + 1}H", *(x // 2 for x in new_locas))
        out_loc_fmt = 0
    else:
        new_loca = struct.pack(f">{ng + 1}I", *new_locas)
        out_loc_fmt = 1

    struct.pack_into(">I", head_b, 8, 0)
    struct.pack_into(">hhhh", head_b, 36, gxMin, gyMin, gxMax, gyMax)
    struct.pack_into(">h", head_b, 50, out_loc_fmt)

    hhea_b = bytearray(tables[b"hhea"])
    asc, desc, lg = struct.unpack_from(">hhh", hhea_b, 4)
    struct.pack_into(">hhhHhhh", hhea_b, 4, asc, desc, lg, adv_max, min_lsb, min_rsb, x_max_ext)

    maxp_b = bytearray(tables[b"maxp"])
    cur_maxP, cur_maxC = struct.unpack_from(">HH", maxp_b, 6)
    actP, actC = cur_maxP, cur_maxC
    for gid in range(ng):
        o1, o2 = new_locas[gid], new_locas[gid + 1]
        if o1 == o2:
            continue
        nc = struct.unpack_from(">h", new_glyf, o1)[0]
        if nc > 0:
            last_pt = struct.unpack_from(">H", new_glyf, o1 + 10 + (nc - 1) * 2)[0] + 1
            actP = max(actP, last_pt)
            actC = max(actC, nc)
    struct.pack_into(">HH", maxp_b, 6, actP, actC)

    tables[b"glyf"] = bytes(new_glyf)
    tables[b"loca"] = new_loca
    tables[b"head"] = bytes(head_b)
    tables[b"hhea"] = bytes(hhea_b)
    tables[b"hmtx"] = bytes(hmtx_b)
    tables[b"maxp"] = bytes(maxp_b)
    if b"gvar" in tables:
        old_gvar_len = len(tables[b"gvar"])
        tables[b"gvar"] = zero_gvar_glyphs(tables[b"gvar"], set(gid_to_repl.keys()))
    else:
        old_gvar_len = 0

    tags = sorted(tables.keys())
    nt = len(tags)
    sr = 1
    es = 0
    while sr * 2 <= nt:
        sr *= 2
        es += 1
    sr *= 16
    rs = nt * 16 - sr

    out = bytearray(struct.pack(">IHHHH", sfnt, nt, sr, es, rs))
    dir_pos = len(out)
    out.extend(b"\x00" * (nt * 16))

    head_file_off = None
    for idx, tag in enumerate(tags):
        td = tables[tag]
        if len(out) % 4:
            out.extend(b"\x00" * (4 - len(out) % 4))
        toff = len(out)
        if tag == b"head":
            head_file_off = toff
        csum = calc_checksum(td)
        out.extend(td)
        struct.pack_into(">4sIII", out, dir_pos + idx * 16, tag, csum, toff, len(td))
    if len(out) % 4:
        out.extend(b"\x00" * (4 - len(out) % 4))

    adj = (0xB1B0AFBA - calc_checksum(bytes(out))) & 0xFFFFFFFF
    struct.pack_into(">I", out, head_file_off + 8, adj)

    with open(dst_path, "wb") as f:
        f.write(out)

    whole_csum = calc_checksum(bytes(out))
    print(f"Template: {orig_path}")
    print(f"Replaced {len(gid_to_repl)} glyphs: {', '.join(replaced_chars)}")
    print(f"gvar: {old_gvar_len} -> {len(tables.get(b'gvar', b''))} bytes")
    print(f"maxp: maxPoints={actP}, maxContours={actC}, locaFormat={out_loc_fmt}")
    print(
        f"Original size: {len(orig_data):,} B | Output size: {len(out):,} B "
        f"(delta: {len(out) - len(orig_data):+,} B)"
    )
    print(f"Whole-file checksum: {hex(whole_csum)} (OK={whole_csum == 0xB1B0AFBA})")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(
            f"Usage: {sys.argv[0]} <SFUI.ttf> <out_SFProRoundedStatusBar.ttf> "
            "[orig_SFProRoundedStatusBar.ttf]"
        )
        sys.exit(1)
    src = sys.argv[1]
    dst = sys.argv[2]
    orig = sys.argv[3] if len(sys.argv) > 3 else find_simulator_template()
    if not orig or not os.path.isfile(orig):
        print(
            "Error: 未找到苹果原版 SFProRoundedStatusBar.ttf 母版。\n"
            "请传入第 3 个参数指定母版路径（可通过 Lara 内置文件管理器从手机 "
            "/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf 导出，"
            "或在 Mac 安装 Xcode iOS 27 Simulator 运行时）。",
            file=sys.stderr,
        )
        sys.exit(2)
    patch_font(src, orig, dst)
