/* Shared binary / TTC / SFNT / cmap / glyf / CFF helpers (pure browser JS) */
(function (global) {
  'use strict';

  function u16(buf, off) { return ((buf[off] << 8) | buf[off + 1]) >>> 0; }
  function i16(buf, off) { const v = u16(buf, off); return v >= 0x8000 ? v - 0x10000 : v; }
  function u32(buf, off) {
    return ((buf[off] * 0x1000000) + ((buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3])) >>> 0;
  }
  function i32(buf, off) { return u32(buf, off) | 0; }

  function writeU16(buf, off, v) { buf[off] = (v >>> 8) & 0xFF; buf[off + 1] = v & 0xFF; }
  function writeI16(buf, off, v) { writeU16(buf, off, v & 0xFFFF); }
  function writeU32(buf, off, v) {
    buf[off] = (v >>> 24) & 0xFF; buf[off + 1] = (v >>> 16) & 0xFF;
    buf[off + 2] = (v >>> 8) & 0xFF; buf[off + 3] = v & 0xFF;
  }
  function writeTag(buf, off, tag) {
    for (let i = 0; i < 4; i++) buf[off + i] = tag.charCodeAt(i);
  }
  function readTag(buf, off) {
    return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
  }

  function calcChecksum(bytes) {
    let sum = 0;
    const len = bytes.length;
    const rem = len % 4;
    const full = len - rem;
    for (let i = 0; i < full; i += 4) {
      sum = (sum + u32(bytes, i)) >>> 0;
    }
    if (rem) {
      let tail = 0;
      for (let i = 0; i < rem; i++) tail |= bytes[full + i] << (24 - i * 8);
      sum = (sum + (tail >>> 0)) >>> 0;
    }
    return sum >>> 0;
  }

  function pad4Len(n) { return (n + 3) & ~3; }

  function concatBytes(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }

  function binSearchParams(n, unit) {
    let sp = 1, es = 0;
    while (sp * 2 <= n) { sp *= 2; es++; }
    const sr = sp * unit;
    return { sr, es, rs: n * unit - sr };
  }

  /* Parse TTC or single SFNT into { isTTC, major, minor, extraHdrLen, subfonts, uniqueTables } */
  function parseFontContainer(bytes) {
    const isTTC = readTag(bytes, 0) === 'ttcf';
    let major = 2, minor = 0, fontOffsets = [0], extraHdrLen = 0;
    if (isTTC) {
      major = u16(bytes, 4);
      minor = u16(bytes, 6);
      const nf = u32(bytes, 8);
      fontOffsets = [];
      for (let i = 0; i < nf; i++) fontOffsets.push(u32(bytes, 12 + i * 4));
      extraHdrLen = Math.max(0, fontOffsets[0] - (12 + 4 * nf));
    }
    const uniqueTables = new Map();
    const tableOrder = [];
    const subfonts = [];
    for (const fo of fontOffsets) {
      const sfnt = u32(bytes, fo);
      const nt = u16(bytes, fo + 4);
      const sr = u16(bytes, fo + 6);
      const es = u16(bytes, fo + 8);
      const rs = u16(bytes, fo + 10);
      const entries = [];
      for (let i = 0; i < nt; i++) {
        const eo = fo + 12 + i * 16;
        const tag = readTag(bytes, eo);
        const csum = u32(bytes, eo + 4);
        const off = u32(bytes, eo + 8);
        const len = u32(bytes, eo + 12);
        const key = off + ':' + len;
        entries.push({ tag, csum, off, len, key });
        if (!uniqueTables.has(key)) {
          uniqueTables.set(key, bytes.slice(off, off + len));
          tableOrder.push({ key, off });
        }
      }
      subfonts.push({ sfnt, sr, es, rs, entries });
    }
    tableOrder.sort((a, b) => a.off - b.off);
    return { isTTC, major, minor, extraHdrLen, subfonts, uniqueTables, tableOrder };
  }

  function rebuildFontContainer(container, updatedTables) {
    const { isTTC, major, minor, extraHdrLen, subfonts, tableOrder } = container;
    const nf = subfonts.length;
    const t0Map = {};
    for (const e of subfonts[0].entries) t0Map[e.tag] = e.key;
    const headKey = t0Map['head'];

    // Zero checkSumAdjustment before computing table checksums
    const headBuf = new Uint8Array(updatedTables.get(headKey));
    writeU32(headBuf, 8, 0);
    updatedTables.set(headKey, headBuf);

    let cursor = 0;
    const fontOffsets = [];
    if (isTTC) {
      cursor = 12 + 4 * nf + extraHdrLen;
      for (const sf of subfonts) {
        fontOffsets.push(cursor);
        cursor += 12 + 16 * sf.entries.length;
      }
    } else {
      fontOffsets.push(0);
      cursor = 12 + 16 * subfonts[0].entries.length;
    }

    // Pre-calculate total output size
    let totalSize = pad4Len(cursor);
    const locs = new Map();
    const placed = [];
    for (const { key } of tableOrder) {
      const td = updatedTables.get(key);
      if (!td) continue;
      const off = totalSize;
      const csum = calcChecksum(td);
      locs.set(key, { off, len: td.length, csum });
      placed.push({ off, td });
      totalSize = pad4Len(totalSize + td.length);
    }

    const out = new Uint8Array(totalSize);
    if (isTTC) {
      writeTag(out, 0, 'ttcf');
      writeU16(out, 4, major);
      writeU16(out, 6, minor);
      writeU32(out, 8, nf);
      for (let i = 0; i < nf; i++) writeU32(out, 12 + i * 4, fontOffsets[i]);
    }
    for (const p of placed) out.set(p.td, p.off);

    for (let idx = 0; idx < nf; idx++) {
      const sf = subfonts[idx];
      const fo = fontOffsets[idx];
      const bs = binSearchParams(sf.entries.length, 16);
      writeU32(out, fo, sf.sfnt);
      writeU16(out, fo + 4, sf.entries.length);
      writeU16(out, fo + 6, bs.sr);
      writeU16(out, fo + 8, bs.es);
      writeU16(out, fo + 10, bs.rs);
      for (let j = 0; j < sf.entries.length; j++) {
        const e = sf.entries[j];
        const loc = locs.get(e.key);
        const eo = fo + 12 + j * 16;
        writeTag(out, eo, e.tag);
        writeU32(out, eo + 4, loc.csum);
        writeU32(out, eo + 8, loc.off);
        writeU32(out, eo + 12, loc.len);
      }
    }

    const hLoc = locs.get(headKey);
    const adj = (0xB1B0AFBA - calcChecksum(out)) >>> 0;
    writeU32(out, hLoc.off + 8, adj);
    return out;
  }

  /* Read cmap (format 12 preferred, fallback format 4) for target codepoints */
  function readCmapMap(cmapBuf, codepoints) {
    const num = u16(cmapBuf, 2);
    let best12 = -1, best4 = -1;
    for (let i = 0; i < num; i++) {
      const pid = u16(cmapBuf, 4 + i * 8);
      const eid = u16(cmapBuf, 6 + i * 8);
      const so = u32(cmapBuf, 8 + i * 8);
      const fmt = u16(cmapBuf, so);
      if (fmt === 12 && ((pid === 3 && eid === 10) || (pid === 0 && eid === 4) || best12 < 0)) best12 = so;
      if (fmt === 4 && ((pid === 3 && eid === 1) || (pid === 0 && eid === 3) || best4 < 0)) best4 = so;
    }
    const map = new Map();
    if (best12 >= 0) {
      const ng = u32(cmapBuf, best12 + 12);
      const remaining = new Set(codepoints);
      for (let gi = 0; gi < ng && remaining.size > 0; gi++) {
        const base = best12 + 16 + gi * 12;
        const sc = u32(cmapBuf, base);
        const ec = u32(cmapBuf, base + 4);
        const sg = u32(cmapBuf, base + 8);
        for (const cp of Array.from(remaining)) {
          if (sc <= cp && cp <= ec) {
            map.set(cp, sg + (cp - sc));
            remaining.delete(cp);
          }
        }
      }
      return map;
    }
    if (best4 >= 0) {
      const scnt = u16(cmapBuf, best4 + 6) >> 1;
      const ecBase = best4 + 14;
      const stBase = best4 + 16 + 2 * scnt;
      const idBase = best4 + 16 + 4 * scnt;
      const irBase = best4 + 16 + 6 * scnt;
      for (const cp of codepoints) {
        if (cp > 0xFFFF) continue;
        for (let si = 0; si < scnt; si++) {
          const ec = u16(cmapBuf, ecBase + si * 2);
          const sc = u16(cmapBuf, stBase + si * 2);
          if (sc <= cp && cp <= ec) {
            const idl = i16(cmapBuf, idBase + si * 2);
            const iro = u16(cmapBuf, irBase + si * 2);
            let gid = 0;
            if (iro === 0) {
              gid = (cp + idl) & 0xFFFF;
            } else {
              const gpos = irBase + si * 2 + iro + (cp - sc) * 2;
              const raw = u16(cmapBuf, gpos);
              if (raw !== 0) gid = (raw + idl) & 0xFFFF;
            }
            if (gid) map.set(cp, gid);
            break;
          }
        }
      }
    }
    return map;
  }

  /* Simple TrueType glyph parse / encode */
  function parseSimpleGlyph(raw) {
    const nc = i16(raw, 0);
    if (nc < 0) return null; // composite
    let pos = 10;
    const endPts = [];
    for (let i = 0; i < nc; i++) { endPts.push(u16(raw, pos)); pos += 2; }
    const instrLen = u16(raw, pos); pos += 2;
    const instr = raw.slice(pos, pos + instrLen); pos += instrLen;
    const nPts = nc > 0 ? endPts[nc - 1] + 1 : 0;
    const flags = [];
    while (flags.length < nPts) {
      const fl = raw[pos++];
      flags.push(fl);
      if (fl & 0x08) {
        const rep = raw[pos++];
        for (let r = 0; r < rep; r++) flags.push(fl);
      }
    }
    const xs = [];
    let cx = 0;
    for (let i = 0; i < nPts; i++) {
      const fl = flags[i];
      if (fl & 0x02) {
        const dx = raw[pos++];
        cx += (fl & 0x10) ? dx : -dx;
      } else if (!(fl & 0x10)) {
        cx += i16(raw, pos); pos += 2;
      }
      xs.push(cx);
    }
    const ys = [];
    let cy = 0;
    for (let i = 0; i < nPts; i++) {
      const fl = flags[i];
      if (fl & 0x04) {
        const dy = raw[pos++];
        cy += (fl & 0x20) ? dy : -dy;
      } else if (!(fl & 0x20)) {
        cy += i16(raw, pos); pos += 2;
      }
      ys.push(cy);
    }
    return { nc, endPts, instr, flags, xs, ys };
  }

  function encodeSimpleGlyph(endPts, instr, origFlags, xs, ys) {
    const nc = endPts.length;
    const nPts = xs.length;
    let xMin = 0, xMax = 0, yMin = 0, yMax = 0;
    if (nPts > 0) {
      xMin = xMax = xs[0]; yMin = yMax = ys[0];
      for (let i = 1; i < nPts; i++) {
        if (xs[i] < xMin) xMin = xs[i]; if (xs[i] > xMax) xMax = xs[i];
        if (ys[i] < yMin) yMin = ys[i]; if (ys[i] > yMax) yMax = ys[i];
      }
    }
    const rawFlags = [];
    const xBytes = [];
    const yBytes = [];
    let px = 0, py = 0;
    for (let i = 0; i < nPts; i++) {
      const dx = xs[i] - px, dy = ys[i] - py;
      px = xs[i]; py = ys[i];
      let fl = origFlags[i] & 0x41;
      if (dx === 0) fl |= 0x10;
      else if (dx >= -255 && dx <= 255) {
        fl |= 0x02 | (dx > 0 ? 0x10 : 0);
        xBytes.push(Math.abs(dx));
      } else {
        xBytes.push((dx >>> 8) & 0xFF, dx & 0xFF);
      }
      if (dy === 0) fl |= 0x20;
      else if (dy >= -255 && dy <= 255) {
        fl |= 0x04 | (dy > 0 ? 0x20 : 0);
        yBytes.push(Math.abs(dy));
      } else {
        yBytes.push((dy >>> 8) & 0xFF, dy & 0xFF);
      }
      rawFlags.push(fl);
    }
    const outFlags = [];
    for (let i = 0; i < rawFlags.length; ) {
      const fl = rawFlags[i];
      let rep = 0;
      while (i + 1 + rep < rawFlags.length && rawFlags[i + 1 + rep] === fl && rep < 255) rep++;
      if (rep > 0) { outFlags.push(fl | 0x08, rep); }
      else outFlags.push(fl);
      i += 1 + rep;
    }
    const bodyLen = 10 + nc * 2 + 2 + instr.length + outFlags.length + xBytes.length + yBytes.length;
    const padded = pad4Len(bodyLen);
    const out = new Uint8Array(padded);
    writeI16(out, 0, nc);
    writeI16(out, 2, xMin); writeI16(out, 4, yMin);
    writeI16(out, 6, xMax); writeI16(out, 8, yMax);
    let pos = 10;
    for (let i = 0; i < nc; i++) { writeU16(out, pos, endPts[i]); pos += 2; }
    writeU16(out, pos, instr.length); pos += 2;
    out.set(instr, pos); pos += instr.length;
    out.set(outFlags, pos); pos += outFlags.length;
    out.set(xBytes, pos); pos += xBytes.length;
    out.set(yBytes, pos);
    return { bytes: out, bbox: [xMin, yMin, xMax, yMax] };
  }

  /* CFF INDEX / int helpers */
  function readCFFIndex(data, pos) {
    const cnt = u16(data, pos);
    if (cnt === 0) return { items: [], end: pos + 2 };
    const os = data[pos + 2];
    const p = pos + 3;
    const offs = [];
    for (let i = 0; i <= cnt; i++) {
      let v = 0;
      for (let b = 0; b < os; b++) v = v * 256 + data[p + i * os + b];
      offs.push(v);
    }
    const base = p + (cnt + 1) * os - 1;
    const items = [];
    for (let i = 0; i < cnt; i++) items.push(data.subarray(base + offs[i], base + offs[i + 1]));
    return { items, end: base + offs[cnt] };
  }

  function buildCFFIndex(items) {
    const cnt = items.length;
    let total = 1;
    for (const it of items) total += it.length;
    let os = 4;
    if (total < 256) os = 1;
    else if (total < 65536) os = 2;
    else if (total < 16777216) os = 3;
    const out = new Uint8Array(3 + (cnt + 1) * os + (total - 1));
    writeU16(out, 0, cnt);
    out[2] = os;
    let cur = 1;
    for (let i = 0; i <= cnt; i++) {
      let v = cur;
      for (let b = os - 1; b >= 0; b--) { out[3 + i * os + b] = v & 0xFF; v = Math.floor(v / 256); }
      if (i < cnt) cur += items[i].length;
    }
    let pos = 3 + (cnt + 1) * os;
    for (const it of items) { out.set(it, pos); pos += it.length; }
    return out;
  }

  function encodeCFFInt(v) {
    v = Math.round(v);
    if (v >= -107 && v <= 107) return new Uint8Array([v + 139]);
    if (v >= 108 && v <= 1131) { v -= 108; return new Uint8Array([(v >> 8) + 247, v & 0xFF]); }
    if (v >= -1131 && v <= -108) { v = -v - 108; return new Uint8Array([(v >> 8) + 251, v & 0xFF]); }
    return new Uint8Array([28, (v >>> 8) & 0xFF, v & 0xFF]);
  }

  function parseCFFDict(dict) {
    let i = 0;
    let stack = [];
    const entries = {};
    while (i < dict.length) {
      const b = dict[i];
      if (b <= 21) {
        let op = b, sz = 1;
        if (b === 12) { op = 1200 + dict[i + 1]; sz = 2; }
        entries[op] = stack;
        stack = [];
        i += sz;
      } else if (b === 28) {
        stack.push({ kind: 'i2', pos: i, val: i16(dict, i + 1) }); i += 3;
      } else if (b === 29) {
        stack.push({ kind: 'i4', pos: i, val: i32(dict, i + 1) }); i += 5;
      } else if (b === 30) {
        let j = i + 1;
        while (j < dict.length) {
          const nb = dict[j++];
          if ((nb & 0x0F) === 0x0F || (nb >> 4) === 0x0F) break;
        }
        stack.push({ kind: 'flt', pos: i, val: 0 }); i = j;
      } else if (b >= 32 && b <= 246) {
        stack.push({ kind: 'i1', pos: i, val: b - 139 }); i += 1;
      } else if (b >= 247 && b <= 250) {
        stack.push({ kind: 'i2p', pos: i, val: (b - 247) * 256 + dict[i + 1] + 108 }); i += 2;
      } else if (b >= 251 && b <= 254) {
        stack.push({ kind: 'i2n', pos: i, val: -(b - 251) * 256 - dict[i + 1] - 108 }); i += 2;
      } else {
        i += 1;
      }
    }
    return entries;
  }

  /* Compute exact bbox of a Type 2 CFF charstring (supports direct rmoveto/lines/curves, no subrs) */
  function measureCFFCharstringBBox(cs) {
    let i = 0, stack = [];
    let cx = 0, cy = 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let hasPt = false, firstMove = null, firstMoveEnd = -1, firstMovePrefix = [];
    function pt(x, y) {
      hasPt = true;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    let stemCount = 0;
    while (i < cs.length) {
      const b = cs[i];
      if (b === 28) { stack.push(i16(cs, i + 1)); i += 3; }
      else if (b === 255) { stack.push(i32(cs, i + 1) / 65536); i += 5; }
      else if (b >= 32 && b <= 246) { stack.push(b - 139); i += 1; }
      else if (b >= 247 && b <= 250) { stack.push((b - 247) * 256 + cs[i + 1] + 108); i += 2; }
      else if (b >= 251 && b <= 254) { stack.push(-(b - 251) * 256 - cs[i + 1] - 108); i += 2; }
      else if (b === 12) {
        const op2 = cs[i + 1]; i += 2;
        if (op2 === 35 || op2 === 34 || op2 === 36 || op2 === 37) {
          // flex unsupported for simple bbox fallback
          return null;
        }
        stack = [];
      } else {
        i += 1;
        if (b === 1 || b === 18 || b === 3 || b === 23) { // hints
          stemCount += Math.floor(stack.length / 2); stack = [];
        } else if (b === 19 || b === 20) { // hintmask/cntrmask
          stemCount += Math.floor(stack.length / 2); stack = [];
          i += Math.ceil(stemCount / 8);
        } else if (b === 10 || b === 29) { // subr calls
          return null;
        } else if (b === 21) { // rmoveto
          if (firstMove === null && stack.length >= 2) {
            firstMove = { x: stack[stack.length - 2], y: stack[stack.length - 1] };
            firstMoveEnd = i;
            firstMovePrefix = stack.slice(0, stack.length - 2);
          }
          cx += stack[stack.length - 2]; cy += stack[stack.length - 1];
          pt(cx, cy); stack = [];
        } else if (b === 22) { // hmoveto
          if (firstMove === null && stack.length >= 1) return null;
          cx += stack[stack.length - 1]; pt(cx, cy); stack = [];
        } else if (b === 4) { // vmoveto
          if (firstMove === null && stack.length >= 1) return null;
          cy += stack[stack.length - 1]; pt(cx, cy); stack = [];
        } else if (b === 5) { // rlineto
          for (let k = 0; k + 1 < stack.length; k += 2) { cx += stack[k]; cy += stack[k + 1]; pt(cx, cy); }
          stack = [];
        } else if (b === 6) { // hlineto
          let horiz = true;
          for (const v of stack) { if (horiz) cx += v; else cy += v; pt(cx, cy); horiz = !horiz; }
          stack = [];
        } else if (b === 7) { // vlineto
          let vert = true;
          for (const v of stack) { if (vert) cy += v; else cx += v; pt(cx, cy); vert = !vert; }
          stack = [];
        } else if (b === 8) { // rrcurveto
          for (let k = 0; k + 5 < stack.length; k += 6) {
            cx += stack[k]; cy += stack[k + 1]; pt(cx, cy);
            cx += stack[k + 2]; cy += stack[k + 3]; pt(cx, cy);
            cx += stack[k + 4]; cy += stack[k + 5]; pt(cx, cy);
          }
          stack = [];
        } else if (b === 27) { // hhcurveto
          let k = 0;
          if (stack.length % 4 === 1) { cy += stack[k++]; }
          for (; k + 3 < stack.length; k += 4) {
            cx += stack[k]; pt(cx, cy);
            cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
            cx += stack[k + 3]; pt(cx, cy);
          }
          stack = [];
        } else if (b === 26) { // vvcurveto
          let k = 0;
          if (stack.length % 4 === 1) { cx += stack[k++]; }
          for (; k + 3 < stack.length; k += 4) {
            cy += stack[k]; pt(cx, cy);
            cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
            cy += stack[k + 3]; pt(cx, cy);
          }
          stack = [];
        } else if (b === 30) { // vhcurveto
          let k = 0, vert = true;
          while (k + 3 < stack.length) {
            const extra = (k + 5 === stack.length) ? stack[k + 4] : 0;
            if (vert) {
              cy += stack[k]; pt(cx, cy);
              cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
              cx += stack[k + 3]; cy += extra; pt(cx, cy);
            } else {
              cx += stack[k]; pt(cx, cy);
              cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
              cy += stack[k + 3]; cx += extra; pt(cx, cy);
            }
            k += (extra !== 0 || k + 5 === stack.length) ? 5 : 4;
            vert = !vert;
          }
          stack = [];
        } else if (b === 31) { // hvcurveto
          let k = 0, horiz = true;
          while (k + 3 < stack.length) {
            const extra = (k + 5 === stack.length) ? stack[k + 4] : 0;
            if (horiz) {
              cx += stack[k]; pt(cx, cy);
              cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
              cy += stack[k + 3]; cx += extra; pt(cx, cy);
            } else {
              cy += stack[k]; pt(cx, cy);
              cx += stack[k + 1]; cy += stack[k + 2]; pt(cx, cy);
              cx += stack[k + 3]; cy += extra; pt(cx, cy);
            }
            k += (extra !== 0 || k + 5 === stack.length) ? 5 : 4;
            horiz = !horiz;
          }
          stack = [];
        } else if (b === 24) { // rcurveline
          let k = 0;
          for (; k + 7 < stack.length; k += 6) {
            cx += stack[k]; cy += stack[k + 1]; pt(cx, cy);
            cx += stack[k + 2]; cy += stack[k + 3]; pt(cx, cy);
            cx += stack[k + 4]; cy += stack[k + 5]; pt(cx, cy);
          }
          if (k + 1 < stack.length) { cx += stack[k]; cy += stack[k + 1]; pt(cx, cy); }
          stack = [];
        } else if (b === 25) { // rlinecurve
          let k = 0;
          for (; k + 7 < stack.length; k += 2) { cx += stack[k]; cy += stack[k + 1]; pt(cx, cy); }
          if (k + 5 < stack.length) {
            cx += stack[k]; cy += stack[k + 1]; pt(cx, cy);
            cx += stack[k + 2]; cy += stack[k + 3]; pt(cx, cy);
            cx += stack[k + 4]; cy += stack[k + 5]; pt(cx, cy);
          }
          stack = [];
        } else if (b === 14) { // endchar
          break;
        } else {
          stack = [];
        }
      }
    }
    if (!hasPt || firstMove === null) return null;
    return { xMin: minX, xMax: maxX, yMin: minY, yMax: maxY, firstMove, firstMoveEnd, firstMovePrefix };
  }

  function shiftCFFCharstring(cs, dx, dy) {
    if (dx === 0 && dy === 0) return cs;
    const info = measureCFFCharstringBBox(cs);
    if (!info) return null;
    const parts = [];
    for (const v of info.firstMovePrefix) parts.push(encodeCFFInt(v));
    parts.push(encodeCFFInt(info.firstMove.x + dx));
    parts.push(encodeCFFInt(info.firstMove.y + dy));
    parts.push(new Uint8Array([21]));
    parts.push(cs.subarray(info.firstMoveEnd));
    return concatBytes(parts);
  }

  global.FontBin = {
    u16, i16, u32, i32,
    writeU16, writeI16, writeU32, writeTag, readTag,
    calcChecksum, pad4Len, concatBytes, binSearchParams,
    parseFontContainer, rebuildFontContainer,
    readCmapMap,
    parseSimpleGlyph, encodeSimpleGlyph,
    readCFFIndex, buildCFFIndex, encodeCFFInt, parseCFFDict,
    measureCFFCharstringBBox, shiftCFFCharstring,
  };
})(typeof window !== 'undefined' ? window : globalThis);
