/* Pure browser SFUI.ttf subsetter & OTF->TTF converter using opentype.js */
(function (global) {
  'use strict';
  const B = global.FontBin;

  const TARGET_CPS = (() => {
    const set = new Set();
    for (let c = 0x0020; c <= 0x007E; c++) set.add(c);
    for (let c = 0x00A0; c <= 0x00FF; c++) set.add(c);
    const extra = '–—‘’‚“”„•…·†‡‰‹›€™−×÷±≈≠≤≥∞√°′″℃℉¥€£¢₹₩←→↑↓↔✓✗★☆♡♥●○■□▲△';
    for (const ch of extra) set.add(ch.codePointAt(0));
    return Array.from(set).filter(cp => cp <= 0xFFFF).sort((a, b) => a - b);
  })();

  const KEEP_TABLES = new Set([
    'CFF ', 'CFF2', 'OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post',
  ]);

  /* Extract first SFNT face and strip layout/signature tables (GDEF/GSUB/GPOS/DSIG/...)
   * so opentype.js never crashes on GDEF v0.0/v1.2 (e.g. LiyuShoushu.ttf, ChenYuluoyan). */
  function extractFirstSFNT(bytes) {
    if (!bytes || bytes.length < 12) {
      throw new Error('文件太小，不是有效的字体文件');
    }
    const sig = B.u32(bytes, 0);
    const validSig = sig === 0x00010000 || sig === 0x4F54544F || sig === 0x74727565 || sig === 0x74797031 || sig === 0x74746366;
    if (!validSig) {
      throw new Error('不是有效的字体文件（仅支持 .ttf / .otf / .ttc）');
    }
    const c = B.parseFontContainer(bytes);
    const sf = c.subfonts[0];
    const entries = sf.entries
      .filter(e => KEEP_TABLES.has(e.tag))
      .slice()
      .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    const nt = entries.length;
    const bs = B.binSearchParams(nt, 16);
    let cursor = B.pad4Len(12 + nt * 16);
    const chunks = [];
    const header = new Uint8Array(cursor);
    B.writeU32(header, 0, sf.sfnt);
    B.writeU16(header, 4, nt);
    B.writeU16(header, 6, bs.sr);
    B.writeU16(header, 8, bs.es);
    B.writeU16(header, 10, bs.rs);
    for (let i = 0; i < nt; i++) {
      const e = entries[i];
      const td = c.uniqueTables.get(e.key);
      const eo = 12 + i * 16;
      B.writeTag(header, eo, e.tag);
      B.writeU32(header, eo + 4, e.csum);
      B.writeU32(header, eo + 8, cursor);
      B.writeU32(header, eo + 12, td.length);
      chunks.push({ off: cursor, td });
      cursor = B.pad4Len(cursor + td.length);
    }
    const out = new Uint8Array(cursor);
    out.set(header, 0);
    for (const ch of chunks) out.set(ch.td, ch.off);
    return out.buffer;
  }

  function cubicToQuads(p0, p1, p2, p3, tol, depth) {
    const errX = Math.abs(p0.x - 3 * p1.x + 3 * p2.x - p3.x) / 8;
    const errY = Math.abs(p0.y - 3 * p1.y + 3 * p2.y - p3.y) / 8;
    if (Math.hypot(errX, errY) <= tol || depth >= 6) {
      return [{
        ctrl: { x: (3 * p1.x - p0.x + 3 * p2.x - p3.x) / 4, y: (3 * p1.y - p0.y + 3 * p2.y - p3.y) / 4 },
        end: p3,
      }];
    }
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const p01 = mid(p0, p1), p12 = mid(p1, p2), p23 = mid(p2, p3);
    const p012 = mid(p01, p12), p123 = mid(p12, p23), p0123 = mid(p012, p123);
    return cubicToQuads(p0, p01, p012, p0123, tol, depth + 1)
      .concat(cubicToQuads(p0123, p123, p23, p3, tol, depth + 1));
  }

  function signedArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      a += p1.x * p2.y - p2.x * p1.y;
    }
    return a / 2;
  }

  function pathToContours(cmds, scale, reverseForCFF) {
    const contours = [];
    let cur = [];
    let cx = 0, cy = 0, sx = 0, sy = 0;
    const r = v => Math.round(v * scale);

    for (const cmd of cmds) {
      if (cmd.type === 'M') {
        if (cur.length > 0) { contours.push(cur); cur = []; }
        cur.push({ x: r(cmd.x), y: r(cmd.y), on: true });
        cx = cmd.x; cy = cmd.y; sx = cmd.x; sy = cmd.y;
      } else if (cmd.type === 'L') {
        const px = r(cmd.x), py = r(cmd.y);
        const last = cur[cur.length - 1];
        if (!last || !last.on || last.x !== px || last.y !== py) {
          cur.push({ x: px, y: py, on: true });
        }
        cx = cmd.x; cy = cmd.y;
      } else if (cmd.type === 'Q') {
        cur.push({ x: r(cmd.x1), y: r(cmd.y1), on: false });
        cur.push({ x: r(cmd.x), y: r(cmd.y), on: true });
        cx = cmd.x; cy = cmd.y;
      } else if (cmd.type === 'C') {
        const quads = cubicToQuads(
          { x: cx * scale, y: cy * scale },
          { x: cmd.x1 * scale, y: cmd.y1 * scale },
          { x: cmd.x2 * scale, y: cmd.y2 * scale },
          { x: cmd.x * scale, y: cmd.y * scale },
          0.75, 0
        );
        for (const q of quads) {
          cur.push({ x: Math.round(q.ctrl.x), y: Math.round(q.ctrl.y), on: false });
          cur.push({ x: Math.round(q.end.x), y: Math.round(q.end.y), on: true });
        }
        cx = cmd.x; cy = cmd.y;
      } else if (cmd.type === 'Z') {
        if (cur.length > 1) {
          const f = cur[0], l = cur[cur.length - 1];
          if (f.on && l.on && f.x === l.x && f.y === l.y) cur.pop();
        }
        if (cur.length >= 3) contours.push(cur);
        cur = [];
        cx = sx; cy = sy;
      }
    }
    if (cur.length >= 3) contours.push(cur);

    // For CFF inputs (CCW outer), reverse contours to TrueType CW winding
    if (reverseForCFF) return contours.map(pts => pts.slice().reverse());
    return contours;
  }

  function buildCmapFmt4(entries) {
    entries.sort((a, b) => a.cp - b.cp);
    const segs = [];
    for (const e of entries) {
      const last = segs[segs.length - 1];
      if (last && e.cp === last.end + 1) {
        last.end = e.cp;
        last.gids.push(e.gid);
      } else {
        segs.push({ start: e.cp, end: e.cp, gids: [e.gid] });
      }
    }
    segs.push({ start: 0xFFFF, end: 0xFFFF, gids: [0] });
    const scnt = segs.length;
    const endC = [], startC = [], idD = [], idRO = [], gArr = [];
    for (let idx = 0; idx < scnt; idx++) {
      const s = segs[idx];
      startC.push(s.start); endC.push(s.end);
      if (s.start === 0xFFFF) {
        idD.push(1); idRO.push(0);
      } else {
        let seq = true;
        for (let k = 1; k < s.gids.length; k++) {
          if (s.gids[k] !== s.gids[0] + k) { seq = false; break; }
        }
        if (seq) {
          idD.push((s.gids[0] - s.start) & 0xFFFF); idRO.push(0);
        } else {
          idD.push(0);
          idRO.push((scnt - idx) * 2 + gArr.length * 2);
          for (const g of s.gids) gArr.push(g);
        }
      }
    }
    const fmtLen = 16 + scnt * 8 + gArr.length * 2;
    const bs = B.binSearchParams(scnt, 2);
    const sub = new Uint8Array(fmtLen);
    B.writeU16(sub, 0, 4);
    B.writeU16(sub, 2, fmtLen);
    B.writeU16(sub, 4, 0);
    B.writeU16(sub, 6, scnt * 2);
    B.writeU16(sub, 8, bs.sr);
    B.writeU16(sub, 10, bs.es);
    B.writeU16(sub, 12, bs.rs);
    let p = 14;
    for (const v of endC) { B.writeU16(sub, p, v); p += 2; }
    B.writeU16(sub, p, 0); p += 2;
    for (const v of startC) { B.writeU16(sub, p, v); p += 2; }
    for (const v of idD) { B.writeU16(sub, p, v); p += 2; }
    for (const v of idRO) { B.writeU16(sub, p, v); p += 2; }
    for (const v of gArr) { B.writeU16(sub, p, v); p += 2; }

    const cmap = new Uint8Array(20 + sub.length);
    B.writeU16(cmap, 0, 0); B.writeU16(cmap, 2, 2);
    B.writeU16(cmap, 4, 0); B.writeU16(cmap, 6, 3); B.writeU32(cmap, 8, 20);
    B.writeU16(cmap, 12, 3); B.writeU16(cmap, 14, 1); B.writeU32(cmap, 16, 20);
    cmap.set(sub, 20);
    return cmap;
  }

  const SFUI_AXES = [
    ['opsz', 19.9, 20.0, 20.0, 0, 'Optical Size'],
    ['GRAD', 400.0, 400.0, 1000.0, 1, 'GRAD'],
    ['YAXS', 400.0, 400.0, 1000.0, 1, 'YAXS'],
    ['wght', 1.0, 400.0, 1000.0, 0, 'Weight'],
  ];

  const SFUI_INSTANCES = [
    ['Ultrathin', '.SFUI-Ultrathin', [20.0, 400.0, 400.0, 1.0]],
    ['Ultrathin G1', '.SFUI-UltrathinG1', [20.0, 408.4, 400.0, 1.0]],
    ['Ultrathin G2', '.SFUI-UltrathinG2', [20.0, 416.8, 400.0, 1.0]],
    ['Ultrathin G3', '.SFUI-UltrathinG3', [20.0, 425.2, 400.0, 1.0]],
    ['Ultrathin G4', '.SFUI-UltrathinG4', [20.0, 433.6, 400.0, 1.0]],
    ['Ultralight', '.SFUI-Ultralight', [20.0, 400.0, 400.0, 28.93]],
    ['Ultralight G1', '.SFUI-UltralightG1', [20.0, 425.2, 400.0, 28.93]],
    ['Ultralight G2', '.SFUI-UltralightG2', [20.0, 450.4, 400.0, 28.93]],
    ['Ultralight G3', '.SFUI-UltralightG3', [20.0, 475.6, 400.0, 28.93]],
    ['Ultralight G4', '.SFUI-UltralightG4', [20.0, 500.8, 400.0, 28.93]],
    ['Thin', '.SFUI-Thin', [20.0, 400.0, 400.0, 112.72]],
    ['Thin G1', '.SFUI-ThinG1', [20.0, 449.2, 400.0, 112.72]],
    ['Thin G2', '.SFUI-ThinG2', [20.0, 498.4, 400.0, 112.72]],
    ['Thin G3', '.SFUI-ThinG3', [20.0, 547.6, 400.0, 112.72]],
    ['Thin G4', '.SFUI-ThinG4', [20.0, 596.8, 400.0, 112.72]],
    ['Light', '.SFUI-Light', [20.0, 400.0, 400.0, 276.31]],
    ['Light G1', '.SFUI-LightG1', [20.0, 437.2, 400.0, 276.31]],
    ['Light G2', '.SFUI-LightG2', [20.0, 474.4, 400.0, 276.31]],
    ['Light G3', '.SFUI-LightG3', [20.0, 511.6, 400.0, 276.31]],
    ['Light G4', '.SFUI-LightG4', [20.0, 548.8, 400.0, 276.31]],
    ['Regular', '.SFUI-Regular', [20.0, 400.0, 400.0, 400.0]],
    ['Regular G1', '.SFUI-RegularG1', [20.0, 421.0, 409.0, 400.0]],
    ['Regular G2', '.SFUI-RegularG2', [20.0, 442.0, 412.0, 400.0]],
    ['Regular G3', '.SFUI-RegularG3', [20.0, 457.9, 408.1, 400.0]],
    ['Regular G4', '.SFUI-RegularG4', [20.0, 486.4, 400.0, 400.0]],
    ['Medium', '.SFUI-Medium', [20.0, 400.0, 400.0, 508.0]],
    ['Medium G1', '.SFUI-MediumG1', [20.0, 416.56, 400.0, 508.0]],
    ['Medium G2', '.SFUI-MediumG2', [20.0, 433.12, 400.0, 508.0]],
    ['Medium G3', '.SFUI-MediumG3', [20.0, 449.68, 400.0, 508.0]],
    ['Medium G4', '.SFUI-MediumG4', [20.0, 466.24, 400.0, 508.0]],
    ['Semibold', '.SFUI-Semibold', [20.0, 400.0, 400.0, 590.8]],
    ['Semibold G1', '.SFUI-SemiboldG1', [20.0, 421.84, 400.0, 590.8]],
    ['Semibold G2', '.SFUI-SemiboldG2', [20.0, 443.68, 400.0, 590.8]],
    ['Semibold G3', '.SFUI-SemiboldG3', [20.0, 465.52, 400.0, 590.8]],
    ['Semibold G4', '.SFUI-SemiboldG4', [20.0, 487.36, 400.0, 590.8]],
    ['Bold', '.SFUI-Bold', [20.0, 400.0, 400.0, 700.0]],
    ['Bold G1', '.SFUI-BoldG1', [20.0, 436.0, 442.0, 700.0]],
    ['Bold G2', '.SFUI-BoldG2', [20.0, 472.0, 424.0, 700.0]],
    ['Bold G3', '.SFUI-BoldG3', [20.0, 508.0, 406.0, 700.0]],
    ['Bold G4', '.SFUI-BoldG4', [20.0, 526.72, 400.0, 700.0]],
    ['Heavy', '.SFUI-Heavy', [20.0, 400.0, 400.0, 858.4]],
    ['Heavy G1', '.SFUI-HeavyG1', [20.0, 428.32, 400.0, 858.4]],
    ['Heavy G2', '.SFUI-HeavyG2', [20.0, 456.64, 400.0, 858.4]],
    ['Heavy G3', '.SFUI-HeavyG3', [20.0, 484.96, 400.0, 858.4]],
    ['Heavy G4', '.SFUI-HeavyG4', [20.0, 513.28, 400.0, 858.4]],
    ['Black', '.SFUI-Black', [20.0, 400.0, 400.0, 1000.0]],
  ];

  function buildSFUIFvarAndName() {
    const pairs = [
      [1, 'System Font'], [2, 'Regular'], [3, 'System Font:Version 1.00'],
      [4, 'System Font'], [5, 'Version 1.00'], [6, '.SFUI-Regular'],
      [16, 'System Font'], [17, 'Regular'], [25, '.SFUI'],
    ];
    let nextId = 256;
    const axisIds = [];
    for (const ax of SFUI_AXES) {
      const id = nextId++;
      axisIds.push(id);
      pairs.push([id, ax[5]]);
    }
    const instRecords = [];
    for (const [subName, psName, coords] of SFUI_INSTANCES) {
      const snid = nextId++;
      const psnid = nextId++;
      pairs.push([snid, subName]);
      pairs.push([psnid, psName]);
      instRecords.push({ snid, psnid, coords });
    }

    // Build OpenType fvar v1.0 (4 axes, 46 instances, incl. postScriptNameID)
    const ac = SFUI_AXES.length;
    const ic = instRecords.length;
    const axSize = 20;
    const instSize = 6 + 4 * ac;
    const fvar = new Uint8Array(16 + ac * axSize + ic * instSize);
    B.writeU16(fvar, 0, 1); B.writeU16(fvar, 2, 0);
    B.writeU16(fvar, 4, 16); B.writeU16(fvar, 6, 2);
    B.writeU16(fvar, 8, ac); B.writeU16(fvar, 10, axSize);
    B.writeU16(fvar, 12, ic); B.writeU16(fvar, 14, instSize);
    const fx = v => Math.round(v * 65536) >>> 0;
    for (let i = 0; i < ac; i++) {
      const [tag, mn, df, mx, flg] = SFUI_AXES[i];
      const o = 16 + i * axSize;
      B.writeTag(fvar, o, tag);
      B.writeU32(fvar, o + 4, fx(mn));
      B.writeU32(fvar, o + 8, fx(df));
      B.writeU32(fvar, o + 12, fx(mx));
      B.writeU16(fvar, o + 16, flg);
      B.writeU16(fvar, o + 18, axisIds[i]);
    }
    let pos = 16 + ac * axSize;
    for (const r of instRecords) {
      B.writeU16(fvar, pos, r.snid);
      B.writeU16(fvar, pos + 2, 0);
      for (let k = 0; k < ac; k++) B.writeU32(fvar, pos + 4 + k * 4, fx(r.coords[k]));
      B.writeU16(fvar, pos + 4 + ac * 4, r.psnid);
      pos += instSize;
    }

    // Build UTF-16BE Windows name table matching fvar nameIDs (sorted by nameID)
    pairs.sort((a, b) => a[0] - b[0]);
    const encoded = pairs.map(([nid, s]) => {
      const b = new Uint8Array(s.length * 2);
      for (let i = 0; i < s.length; i++) B.writeU16(b, i * 2, s.charCodeAt(i));
      return { nid, b };
    });
    const strOff = 6 + encoded.length * 12;
    const strTotal = encoded.reduce((a, e) => a + e.b.length, 0);
    const name = new Uint8Array(strOff + strTotal);
    B.writeU16(name, 0, 0); B.writeU16(name, 2, encoded.length); B.writeU16(name, 4, strOff);
    let sp = 0;
    for (let i = 0; i < encoded.length; i++) {
      const e = encoded[i];
      const ro = 6 + i * 12;
      B.writeU16(name, ro, 3); B.writeU16(name, ro + 2, 1); B.writeU16(name, ro + 4, 0x0409);
      B.writeU16(name, ro + 6, e.nid); B.writeU16(name, ro + 8, e.b.length); B.writeU16(name, ro + 10, sp);
      name.set(e.b, strOff + sp);
      sp += e.b.length;
    }
    return { fvar, name };
  }

  function convertToSFUI(bytes) {
    if (!global.opentype) throw new Error('opentype.js 未加载');
    const logs = [];
    const targetUPM = 2048;
    const rawSfnt = extractFirstSFNT(bytes);
    const sfntTag = B.u32(new Uint8Array(rawSfnt), 0);
    const isCFF = sfntTag === 0x4F54544F; // 'OTTO'
    const font = global.opentype.parse(rawSfnt);
    const srcUPM = font.unitsPerEm;
    const scale = targetUPM / srcUPM;
    const fam = (font.names.fontFamily && (font.names.fontFamily.en || Object.values(font.names.fontFamily)[0])) || 'CustomLatin';
    logs.push(`源字体：${fam}（${isCFF ? 'OTF/CFF' : 'TrueType/glyf'}，UPM=${srcUPM}）`);

    const glyphs = [];
    const asc = Math.round((font.ascender || srcUPM * 0.88) * scale);
    const desc = Math.round((font.descender || -srcUPM * 0.12) * scale);
    const lg = Math.round(((font.tables.hhea && font.tables.hhea.lineGap) || 0) * scale);
    const xH = Math.round(((font.tables.os2 && font.tables.os2.sxHeight) || srcUPM * 0.5) * scale);
    const capH = Math.round(((font.tables.os2 && font.tables.os2.sCapHeight) || srcUPM * 0.72) * scale);

    // gid 0 = .notdef box
    const ndW = Math.round(targetUPM * 0.5);
    glyphs.push({
      contours: [
        [{ x: 100, y: 0, on: true }, { x: 100, y: asc, on: true }, { x: ndW - 100, y: asc, on: true }, { x: ndW - 100, y: 0, on: true }],
        [{ x: 180, y: 80, on: true }, { x: ndW - 180, y: 80, on: true }, { x: ndW - 180, y: asc - 80, on: true }, { x: 180, y: asc - 80, on: true }],
      ],
      aw: ndW,
      lsb: 100,
    });

    const srcToNew = new Map();
    const cmapEntries = [];

    for (const cp of TARGET_CPS) {
      const ch = String.fromCharCode(cp);
      const sg = font.charToGlyph(ch);
      if (!sg || sg.index === 0) continue;
      if (srcToNew.has(sg.index)) {
        cmapEntries.push({ cp, gid: srcToNew.get(sg.index) });
        continue;
      }
      const aw = Math.max(0, Math.round((sg.advanceWidth || 0) * scale));
      const cmds = sg.path ? sg.path.commands : [];
      const contours = pathToContours(cmds, scale, isCFF);
      let lsb = 0;
      if (contours.length > 0 && contours[0].length > 0) {
        lsb = contours[0][0].x;
        for (const c of contours) for (const pt of c) if (pt.x < lsb) lsb = pt.x;
      }
      const newGid = glyphs.length;
      glyphs.push({ contours, aw, lsb });
      srcToNew.set(sg.index, newGid);
      cmapEntries.push({ cp, gid: newGid });
    }

    // Encode glyf + loca + hmtx
    const glyfChunks = [];
    const locas = [0];
    let cur = 0;
    const hmtx = new Uint8Array(glyphs.length * 4);
    let gxMin = 32767, gyMin = 32767, gxMax = -32768, gyMax = -32768;
    let advMax = 0, minLSB = 32767, minRSB = 32767, xMaxExt = -32768;
    let maxPts = 0, maxCnts = 0;

    for (let gid = 0; gid < glyphs.length; gid++) {
      const g = glyphs[gid];
      B.writeU16(hmtx, gid * 4, Math.min(65535, g.aw));
      B.writeI16(hmtx, gid * 4 + 2, g.lsb);
      if (g.contours.length === 0) {
        locas.push(cur);
        continue;
      }
      const endPts = [], flags = [], xs = [], ys = [];
      for (const c of g.contours) {
        for (const pt of c) {
          xs.push(pt.x); ys.push(pt.y); flags.push(pt.on ? 1 : 0);
        }
        endPts.push(xs.length - 1);
      }
      maxPts = Math.max(maxPts, xs.length);
      maxCnts = Math.max(maxCnts, g.contours.length);
      const enc = B.encodeSimpleGlyph(endPts, new Uint8Array(0), flags, xs, ys);
      glyfChunks.push(enc.bytes);
      cur += enc.bytes.length;
      locas.push(cur);
      const [x1, y1, x2, y2] = enc.bbox;
      gxMin = Math.min(gxMin, x1); gyMin = Math.min(gyMin, y1);
      gxMax = Math.max(gxMax, x2); gyMax = Math.max(gyMax, y2);
      advMax = Math.max(advMax, g.aw);
      minLSB = Math.min(minLSB, x1);
      const gw = x2 - x1;
      minRSB = Math.min(minRSB, g.aw - x1 - gw);
      xMaxExt = Math.max(xMaxExt, x1 + gw);
    }

    const glyf = B.concatBytes(glyfChunks);
    const loca = new Uint8Array((glyphs.length + 1) * 4);
    for (let i = 0; i <= glyphs.length; i++) B.writeU32(loca, i * 4, locas[i]);

    const hhea = new Uint8Array(36);
    B.writeU32(hhea, 0, 0x00010000);
    B.writeI16(hhea, 4, asc); B.writeI16(hhea, 6, desc); B.writeI16(hhea, 8, lg);
    B.writeU16(hhea, 10, advMax);
    B.writeI16(hhea, 12, minLSB); B.writeI16(hhea, 14, minRSB); B.writeI16(hhea, 16, xMaxExt);
    B.writeI16(hhea, 18, 1); B.writeU16(hhea, 34, glyphs.length);

    const maxp = new Uint8Array(32);
    B.writeU32(maxp, 0, 0x00010000);
    B.writeU16(maxp, 4, glyphs.length);
    B.writeU16(maxp, 6, maxPts);
    B.writeU16(maxp, 8, maxCnts);
    B.writeU16(maxp, 14, 2);

    const head = new Uint8Array(54);
    B.writeU32(head, 0, 0x00010000);
    B.writeU32(head, 4, 0x00010000);
    B.writeU32(head, 12, 0x5F0F3CF5);
    B.writeU16(head, 16, 0x000B);
    B.writeU16(head, 18, targetUPM);
    B.writeU32(head, 24, 0xE4000000); B.writeU32(head, 32, 0xE4000000);
    B.writeI16(head, 36, gxMin); B.writeI16(head, 38, gyMin);
    B.writeI16(head, 40, gxMax); B.writeI16(head, 42, gyMax);
    B.writeU16(head, 46, 8); B.writeI16(head, 48, 2); B.writeI16(head, 50, 1);

    const post = new Uint8Array(32);
    B.writeU32(post, 0, 0x00030000);
    B.writeI16(post, 8, -Math.round(targetUPM * 0.1));
    B.writeI16(post, 10, Math.round(targetUPM * 0.05));

    const os2 = new Uint8Array(96);
    B.writeU16(os2, 0, 4);
    const avgW = Math.round(glyphs.slice(1).reduce((a, g) => a + g.aw, 0) / Math.max(1, glyphs.length - 1));
    B.writeI16(os2, 2, avgW);
    B.writeU16(os2, 4, 400); B.writeU16(os2, 6, 5);
    B.writeI16(os2, 10, Math.round(targetUPM * 0.65)); B.writeI16(os2, 12, Math.round(targetUPM * 0.6));
    B.writeI16(os2, 16, Math.round(targetUPM * 0.075));
    B.writeI16(os2, 18, Math.round(targetUPM * 0.65)); B.writeI16(os2, 20, Math.round(targetUPM * 0.6));
    B.writeI16(os2, 24, Math.round(targetUPM * 0.35));
    B.writeI16(os2, 26, Math.round(targetUPM * 0.05)); B.writeI16(os2, 28, Math.round(xH * 0.5));
    B.writeU32(os2, 42, 3);
    B.writeTag(os2, 58, 'APPL');
    B.writeU16(os2, 62, 0x00C0);
    B.writeU16(os2, 64, cmapEntries[0] ? cmapEntries[0].cp : 0x20);
    B.writeU16(os2, 66, cmapEntries[cmapEntries.length - 1] ? cmapEntries[cmapEntries.length - 1].cp : 0x7E);
    B.writeI16(os2, 68, asc); B.writeI16(os2, 70, desc); B.writeI16(os2, 72, lg);
    B.writeU16(os2, 74, Math.max(0, gyMax)); B.writeU16(os2, 76, Math.max(0, -gyMin));
    B.writeU32(os2, 78, 1);
    B.writeI16(os2, 86, xH); B.writeI16(os2, 88, capH);
    B.writeU16(os2, 92, 0x20);

    const cmap = buildCmapFmt4(cmapEntries);
    const { fvar, name } = buildSFUIFvarAndName();

    const tableList = [
      ['OS/2', os2], ['cmap', cmap], ['fvar', fvar], ['glyf', glyf], ['head', head],
      ['hhea', hhea], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp],
      ['name', name], ['post', post],
    ];
    const nt = tableList.length;
    const bs = B.binSearchParams(nt, 16);
    let total = B.pad4Len(12 + nt * 16);
    const placed = [];
    for (const [tag, td] of tableList) {
      placed.push({ tag, td, off: total, csum: B.calcChecksum(td) });
      total = B.pad4Len(total + td.length);
    }
    const out = new Uint8Array(total);
    B.writeU32(out, 0, 0x00010000);
    B.writeU16(out, 4, nt); B.writeU16(out, 6, bs.sr); B.writeU16(out, 8, bs.es); B.writeU16(out, 10, bs.rs);
    let headOff = 0;
    for (let i = 0; i < nt; i++) {
      const p = placed[i];
      if (p.tag === 'head') headOff = p.off;
      const eo = 12 + i * 16;
      B.writeTag(out, eo, p.tag); B.writeU32(out, eo + 4, p.csum);
      B.writeU32(out, eo + 8, p.off); B.writeU32(out, eo + 12, p.td.length);
      out.set(p.td, p.off);
    }
    const adj = (0xB1B0AFBA - B.calcChecksum(out)) >>> 0;
    B.writeU32(out, headOff + 8, adj);

    const csumOk = B.calcChecksum(out) === 0xB1B0AFBA;
    logs.push(`已精简保留 ${cmapEntries.length} 个英数符号（共 ${glyphs.length} 个 TrueType 字形，UPM=2048）`);
    logs.push(`已写入 fvar（4 轴 / 46 个 .SFUI-* 字重实例）与 System Font 名称表`);
    logs.push(`输出体积：${(out.length / 1024).toFixed(1)} KB（原文件 ${(bytes.length / 1024 / 1024).toFixed(2)} MB）`);
    logs.push(`整文件校验和：${csumOk ? '通过 (0xb1b0afba)' : '异常'}`);
    return { bytes: out, logs, checksumOk: csumOk, glyphCount: glyphs.length };
  }

  global.SFUITool = { convertToSFUI };
})(typeof window !== 'undefined' ? window : globalThis);
