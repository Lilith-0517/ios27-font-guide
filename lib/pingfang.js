/* Auto-detecting PingFangUI.ttc processor:
 * - Scales UPM -> 1028 (for TrueType glyf TTCs with UPM >= 1800)
 * - Auto-detects CJK punctuation GIDs via cmap (never hardcoded!)
 * - Supports BOTH CFF (OTTO) and TrueType (glyf) TTCs
 * - Moves real glyph outlines + hmtx (zero GPOS kern reliance, works in all iOS apps)
 */
(function (global) {
  'use strict';
  const B = global.FontBin;

  const LOWER_CHARS = ['，', '。', '、'];
  const TRAILING_CHARS = ['，', '。', '、', '；', '：', '！', '？'];
  const OPEN_BRACKETS = ['（', '《', '【', '「', '『', '〈', '〔'];
  const CLOSE_BRACKETS = ['）', '》', '】', '」', '』', '〉', '〕'];
  const ALL_PUNCT = [...TRAILING_CHARS, ...OPEN_BRACKETS, ...CLOSE_BRACKETS];

  // Width presets normalized to UPM=1000
  const WIDTH_PRESETS = {
    wide:  { trail: 1000, period: 1000, quest: 1000, bracketPad: 0 }, // keep 1000 fullwidth
    mid:   { trail: 760,  period: 800,  quest: 840,  bracketPad: 320 },
    tight: { trail: 490,  period: 584,  quest: 720,  bracketPad: 140 },
  };

  function inspectPingFang(bytes) {
    const c = B.parseFontContainer(bytes);
    const t0 = {};
    for (const e of c.subfonts[0].entries) t0[e.tag] = e.key;
    const head = c.uniqueTables.get(t0['head']);
    const maxp = c.uniqueTables.get(t0['maxp']);
    const upm = B.u16(head, 18);
    const numGlyphs = B.u16(maxp, 4);
    const isCFF = Boolean(t0['CFF ']);
    const isGlyf = Boolean(t0['glyf']);
    const cffKeys = new Set();
    const glyfKeys = new Set();
    for (const sf of c.subfonts) {
      for (const e of sf.entries) {
        if (e.tag === 'CFF ') cffKeys.add(e.key);
        if (e.tag === 'glyf') glyfKeys.add(e.key);
      }
    }
    const cmap = c.uniqueTables.get(t0['cmap']);
    const found = B.readCmapMap(cmap, ALL_PUNCT.map(ch => ch.charCodeAt(0)));
    return {
      isTTC: c.isTTC,
      numFonts: c.subfonts.length,
      upm,
      numGlyphs,
      format: isCFF ? 'CFF (OTF)' : (isGlyf ? 'TrueType (glyf)' : 'Unknown'),
      isCFF,
      isGlyf,
      uniqueOutlines: isCFF ? cffKeys.size : glyfKeys.size,
      punctFound: found.size,
      sizeBytes: bytes.length,
    };
  }

  function scaleGlyfUPM(container, updated, t0, newUPM, logs) {
    const headKey = t0['head'], hheaKey = t0['hhea'], hmtxKey = t0['hmtx'];
    const glyfKey = t0['glyf'], locaKey = t0['loca'], maxpKey = t0['maxp'];
    const postKey = t0['post'];

    const oldHead = updated.get(headKey);
    const oldUPM = B.u16(oldHead, 18);
    if (oldUPM === newUPM) return;
    const scale = newUPM / oldUPM;
    const sc = v => Math.round(v * scale);

    const locFmt = B.i16(oldHead, 50);
    const ng = B.u16(updated.get(maxpKey), 4);
    const nhm = B.u16(updated.get(hheaKey), 34);
    const oldLoca = updated.get(locaKey);
    const oldGlyf = updated.get(glyfKey);
    const locas = [];
    for (let i = 0; i <= ng; i++) {
      locas.push(locFmt === 0 ? B.u16(oldLoca, i * 2) * 2 : B.u32(oldLoca, i * 4));
    }

    const glyfChunks = [];
    const newLocas = [0];
    let curOff = 0;
    const bboxes = new Array(ng).fill(null);
    let gxMin = 32767, gyMin = 32767, gxMax = -32768, gyMax = -32768;

    for (let gid = 0; gid < ng; gid++) {
      const o1 = locas[gid], o2 = locas[gid + 1];
      if (o1 === o2) { newLocas.push(curOff); continue; }
      const raw = oldGlyf.subarray(o1, o2);
      const parsed = B.parseSimpleGlyph(raw);
      if (!parsed) {
        throw new Error('暂不支持含复合字形的 TrueType UPM 缩放（gid=' + gid + '）');
      }
      const sxs = parsed.xs.map(sc);
      const sys = parsed.ys.map(sc);
      const enc = B.encodeSimpleGlyph(parsed.endPts, parsed.instr, parsed.flags, sxs, sys);
      glyfChunks.push(enc.bytes);
      curOff += enc.bytes.length;
      newLocas.push(curOff);
      bboxes[gid] = enc.bbox;
      if (sxs.length > 0) {
        gxMin = Math.min(gxMin, enc.bbox[0]);
        gyMin = Math.min(gyMin, enc.bbox[1]);
        gxMax = Math.max(gxMax, enc.bbox[2]);
        gyMax = Math.max(gyMax, enc.bbox[3]);
      }
    }

    const newGlyf = B.concatBytes(glyfChunks);
    const newLoca = new Uint8Array((ng + 1) * 4);
    for (let i = 0; i <= ng; i++) B.writeU32(newLoca, i * 4, newLocas[i]);

    const oldHmtx = updated.get(hmtxKey);
    const newHmtx = new Uint8Array(oldHmtx.length);
    let advMax = 0, minLSB = 32767, minRSB = 32767, xMaxExt = -32768, lastAw = 0;
    for (let gid = 0; gid < ng; gid++) {
      let saw, slsb;
      if (gid < nhm) {
        saw = sc(B.u16(oldHmtx, gid * 4));
        slsb = sc(B.i16(oldHmtx, gid * 4 + 2));
        B.writeU16(newHmtx, gid * 4, Math.max(0, saw));
        B.writeI16(newHmtx, gid * 4 + 2, slsb);
        lastAw = saw;
      } else {
        const p = nhm * 4 + (gid - nhm) * 2;
        slsb = sc(B.i16(oldHmtx, p));
        B.writeI16(newHmtx, p, slsb);
        saw = lastAw;
      }
      const bb = bboxes[gid];
      if (bb) {
        advMax = Math.max(advMax, saw);
        minLSB = Math.min(minLSB, slsb);
        const gw = bb[2] - bb[0];
        minRSB = Math.min(minRSB, saw - slsb - gw);
        xMaxExt = Math.max(xMaxExt, slsb + gw);
      }
    }

    const hhea = new Uint8Array(updated.get(hheaKey));
    B.writeI16(hhea, 4, sc(B.i16(hhea, 4)));
    B.writeI16(hhea, 6, sc(B.i16(hhea, 6)));
    B.writeI16(hhea, 8, sc(B.i16(hhea, 8)));
    B.writeU16(hhea, 10, advMax);
    B.writeI16(hhea, 12, minLSB);
    B.writeI16(hhea, 14, minRSB);
    B.writeI16(hhea, 16, xMaxExt);

    const head = new Uint8Array(oldHead);
    B.writeU16(head, 18, newUPM);
    B.writeI16(head, 36, gxMin); B.writeI16(head, 38, gyMin);
    B.writeI16(head, 40, gxMax); B.writeI16(head, 42, gyMax);
    B.writeI16(head, 50, 1);

    updated.set(glyfKey, newGlyf);
    updated.set(locaKey, newLoca);
    updated.set(hmtxKey, newHmtx);
    updated.set(hheaKey, hhea);
    updated.set(headKey, head);

    if (postKey && updated.has(postKey)) {
      const post = new Uint8Array(updated.get(postKey));
      B.writeI16(post, 8, sc(B.i16(post, 8)));
      B.writeI16(post, 10, sc(B.i16(post, 10)));
      updated.set(postKey, post);
    }

    const os2Keys = new Set();
    for (const sf of container.subfonts) {
      for (const e of sf.entries) if (e.tag === 'OS/2') os2Keys.add(e.key);
    }
    for (const ok of os2Keys) {
      const ob = new Uint8Array(updated.get(ok));
      B.writeI16(ob, 2, sc(B.i16(ob, 2)));
      for (let off = 10; off < 30; off += 2) B.writeI16(ob, off, sc(B.i16(ob, off)));
      B.writeI16(ob, 68, sc(B.i16(ob, 68)));
      B.writeI16(ob, 70, sc(B.i16(ob, 70)));
      B.writeI16(ob, 72, sc(B.i16(ob, 72)));
      B.writeU16(ob, 74, Math.max(0, sc(B.u16(ob, 74))));
      B.writeU16(ob, 76, Math.max(0, sc(B.u16(ob, 76))));
      if (ob.length >= 90) {
        B.writeI16(ob, 86, sc(B.i16(ob, 86)));
        B.writeI16(ob, 88, sc(B.i16(ob, 88)));
      }
      updated.set(ok, ob);
    }
    logs.push(`已缩放 UPM：${oldUPM} → ${newUPM}（全部 ${ng} 个字形与 ${os2Keys.size} 份 OS/2 表同步更新）`);
  }

  function computePunctTargets(ch, bb, aw, upm, opts) {
    const s = upm / 1000;
    const isLower = LOWER_CHARS.includes(ch);
    const isTrail = TRAILING_CHARS.includes(ch);
    const isOpen = OPEN_BRACKETS.includes(ch);
    const isClose = CLOSE_BRACKETS.includes(ch);
    const preset = WIDTH_PRESETS[opts.widthMode] || null;

    let dx = 0, dy = 0, newAw = aw;

    if (isTrail) {
      // Auto-detect centered Taiwan-style punctuation (lsb > 0.22 em)
      const targetLsb = Math.round((ch === '？' ? 90 : (ch === '：' || ch === '！' ? 120 : 100)) * s);
      if (opts.alignMode === 'cn' && bb.xMin > 0.22 * upm) {
        dx = targetLsb - Math.round(bb.xMin);
      }
      // Lower ，。、 ONLY if currently floating vertically centered (yMin > 0.12 em)
      if (opts.alignMode === 'cn' && isLower && bb.yMin > 0.12 * upm) {
        const targetYMin = Math.round((ch === '，' ? -104 : (ch === '。' ? -38 : -33)) * s);
        dy = targetYMin - Math.round(bb.yMin);
      }
      if (preset) {
        if (opts.widthMode === 'wide') {
          newAw = Math.round(preset.trail * s);
        } else {
          const baseW = ch === '。' ? preset.period : (ch === '？' ? preset.quest : preset.trail);
          const minNeeded = Math.round(bb.xMax + dx + 140 * s);
          newAw = Math.min(aw, Math.max(Math.round(baseW * s), minNeeded));
          // For tight mode, keep tightest natural right side
          if (opts.widthMode === 'tight') {
            newAw = Math.min(aw, Math.round(bb.xMax + dx + (ch === '？' ? 160 : 190) * s));
          }
        }
      }
    } else if (isOpen && preset && opts.widthMode !== 'wide') {
      const targetLsb = Math.round(preset.bracketPad * s);
      if (bb.xMin > targetLsb + 30 * s) {
        dx = targetLsb - Math.round(bb.xMin);
        newAw = Math.max(Math.round(bb.xMax - bb.xMin + targetLsb + 40 * s), aw + dx);
      }
    } else if (isClose && preset && opts.widthMode !== 'wide') {
      const rsb = aw - bb.xMax;
      const targetRsb = Math.round(preset.bracketPad * s);
      if (rsb > targetRsb + 30 * s) {
        newAw = Math.max(Math.round(bb.xMax + targetRsb), Math.round(bb.xMax + 40 * s));
      }
    }
    return { dx: Math.round(dx), dy: Math.round(dy), newAw: Math.round(newAw) };
  }

  function patchCFFPunct(updated, t0, opts, logs) {
    const cffKey = t0['CFF '], hmtxKey = t0['hmtx'], hheaKey = t0['hhea'];
    const headKey = t0['head'], cmapKey = t0['cmap'];
    const upm = B.u16(updated.get(headKey), 18);
    const nhm = B.u16(updated.get(hheaKey), 34);
    const cmapMap = B.readCmapMap(updated.get(cmapKey), ALL_PUNCT.map(ch => ch.charCodeAt(0)));

    const cffOrig = updated.get(cffKey);
    const hmtx = new Uint8Array(updated.get(hmtxKey));

    const nameIdx = B.readCFFIndex(cffOrig, cffOrig[2]);
    const tdIdx = B.readCFFIndex(cffOrig, nameIdx.end);
    const td = new Uint8Array(tdIdx.items[0]);
    const tdEntries = B.parseCFFDict(td);

    if (!tdEntries[17] || !tdEntries[1236]) {
      throw new Error('暂不支持无 FDArray 的 CFF 结构');
    }
    const csOff = tdEntries[17][0].val;
    const fdaOp = tdEntries[1236][0];
    if (fdaOp.kind !== 'i4') {
      throw new Error('FDArray 偏移编码不是 4 字节整数，跳过 CFF 修改');
    }
    const fdaOff = fdaOp.val;
    const csIdx = B.readCFFIndex(cffOrig, csOff);
    const fdIdx = B.readCFFIndex(cffOrig, fdaOff);
    const privTail = cffOrig.subarray(fdIdx.end);
    const csItems = csIdx.items.slice();

    let changed = 0, skipped = 0;
    const seenGids = new Set();
    for (const ch of ALL_PUNCT) {
      const gid = cmapMap.get(ch.charCodeAt(0));
      if (!gid || gid >= nhm || gid >= csItems.length || seenGids.has(gid)) continue;
      seenGids.add(gid);
      const cs = csItems[gid];
      const info = B.measureCFFCharstringBBox(cs);
      if (!info) { skipped++; continue; }
      const aw = B.u16(hmtx, gid * 4);
      const lsb = B.i16(hmtx, gid * 4 + 2);
      const { dx, dy, newAw } = computePunctTargets(ch, info, aw, upm, opts);
      if (dx === 0 && dy === 0 && newAw === aw) continue;
      if (dx !== 0 || dy !== 0) {
        const nextCs = B.shiftCFFCharstring(cs, dx, dy);
        if (!nextCs) { skipped++; continue; }
        csItems[gid] = nextCs;
      }
      B.writeU16(hmtx, gid * 4, Math.max(0, newAw));
      B.writeI16(hmtx, gid * 4 + 2, lsb + dx);
      changed++;
    }

    if (changed === 0) {
      logs.push(`未检测到需要调整的 CFF 标点（跳过 ${skipped} 个复杂轮廓）`);
      return;
    }

    const newCsIdx = B.buildCFFIndex(csItems);
    const delta = newCsIdx.length - (csIdx.end - csOff);
    if (csIdx.end !== fdaOff) {
      throw new Error('CFF 内部表顺序不支持安全重排');
    }

    // Check if FDArray[0] has Private DICT offset >= csIdx.end
    const fd0 = new Uint8Array(fdIdx.items[0]);
    const fd0Dict = B.parseCFFDict(fd0);
    let newFdIdxBytes = cffOrig.subarray(fdaOff, fdIdx.end);
    if (fd0Dict[18] && fd0Dict[18].length >= 2 && fd0Dict[18][1].val >= csIdx.end) {
      const pEntry = fd0Dict[18][1];
      if (pEntry.kind !== 'i4') throw new Error('Private DICT 偏移编码非 4 字节，无法安全平移');
      B.writeU32(fd0, pEntry.pos + 1, (pEntry.val + delta) >>> 0);
      const fdItems = fdIdx.items.slice();
      fdItems[0] = fd0;
      newFdIdxBytes = B.buildCFFIndex(fdItems);
      if (newFdIdxBytes.length !== (fdIdx.end - fdaOff)) throw new Error('FDArray 长度变化异常');
    }

    B.writeU32(td, fdaOp.pos + 1, (fdaOff + delta) >>> 0);
    const newTdIdx = B.buildCFFIndex([td]);
    if (newTdIdx.length !== (tdIdx.end - nameIdx.end)) {
      throw new Error('TopDICT 长度变化异常');
    }

    const newCff = B.concatBytes([
      cffOrig.subarray(0, nameIdx.end),
      newTdIdx,
      cffOrig.subarray(tdIdx.end, csOff),
      newCsIdx,
      newFdIdxBytes,
      privTail,
    ]);
    updated.set(cffKey, newCff);
    updated.set(hmtxKey, hmtx);
    logs.push(`已直接修改 CFF 轮廓与 hmtx：调整 ${changed} 个标点` + (skipped ? `（跳过 ${skipped} 个）` : ''));
  }

  function patchGlyfPunct(updated, t0, opts, logs) {
    const glyfKey = t0['glyf'], locaKey = t0['loca'], hmtxKey = t0['hmtx'];
    const hheaKey = t0['hhea'], headKey = t0['head'], maxpKey = t0['maxp'], cmapKey = t0['cmap'];
    const head = new Uint8Array(updated.get(headKey));
    const upm = B.u16(head, 18);
    const locFmt = B.i16(head, 50);
    const ng = B.u16(updated.get(maxpKey), 4);
    const nhm = B.u16(updated.get(hheaKey), 34);
    const cmapMap = B.readCmapMap(updated.get(cmapKey), ALL_PUNCT.map(ch => ch.charCodeAt(0)));
    const oldLoca = updated.get(locaKey);
    const oldGlyf = updated.get(glyfKey);
    const hmtx = new Uint8Array(updated.get(hmtxKey));
    const locas = [];
    for (let i = 0; i <= ng; i++) {
      locas.push(locFmt === 0 ? B.u16(oldLoca, i * 2) * 2 : B.u32(oldLoca, i * 4));
    }

    const shiftByGid = new Map();
    const seen = new Set();
    for (const ch of ALL_PUNCT) {
      const gid = cmapMap.get(ch.charCodeAt(0));
      if (!gid || gid >= nhm || seen.has(gid)) continue;
      seen.add(gid);
      const o1 = locas[gid], o2 = locas[gid + 1];
      if (o1 === o2) continue;
      const raw = oldGlyf.subarray(o1, o2);
      if (B.i16(raw, 0) < 0) continue;
      const bb = { xMin: B.i16(raw, 2), yMin: B.i16(raw, 4), xMax: B.i16(raw, 6), yMax: B.i16(raw, 8) };
      const aw = B.u16(hmtx, gid * 4);
      const lsb = B.i16(hmtx, gid * 4 + 2);
      const { dx, dy, newAw } = computePunctTargets(ch, bb, aw, upm, opts);
      if (dx === 0 && dy === 0 && newAw === aw) continue;
      shiftByGid.set(gid, { dx, dy, newAw, lsb });
    }

    if (shiftByGid.size === 0) {
      logs.push('未检测到需要调整的 TrueType 标点');
      return;
    }

    const chunks = [];
    const newLocas = [0];
    let cur = 0;
    for (let gid = 0; gid < ng; gid++) {
      const o1 = locas[gid], o2 = locas[gid + 1];
      if (o1 === o2) { newLocas.push(cur); continue; }
      const raw = oldGlyf.subarray(o1, o2);
      const adj = shiftByGid.get(gid);
      if (adj && (adj.dx !== 0 || adj.dy !== 0)) {
        const parsed = B.parseSimpleGlyph(raw);
        if (parsed) {
          const enc = B.encodeSimpleGlyph(
            parsed.endPts, parsed.instr, parsed.flags,
            parsed.xs.map(x => x + adj.dx),
            parsed.ys.map(y => y + adj.dy)
          );
          chunks.push(enc.bytes);
          cur += enc.bytes.length;
        } else {
          chunks.push(raw); cur += raw.length;
        }
      } else {
        const pad = B.pad4Len(raw.length);
        if (pad === raw.length) { chunks.push(raw); cur += raw.length; }
        else { const p = new Uint8Array(pad); p.set(raw); chunks.push(p); cur += pad; }
      }
      if (adj) {
        B.writeU16(hmtx, gid * 4, Math.max(0, adj.newAw));
        B.writeI16(hmtx, gid * 4 + 2, adj.lsb + adj.dx);
      }
      newLocas.push(cur);
    }

    const newLoca = new Uint8Array((ng + 1) * 4);
    for (let i = 0; i <= ng; i++) B.writeU32(newLoca, i * 4, newLocas[i]);
    B.writeI16(head, 50, 1);
    updated.set(glyfKey, B.concatBytes(chunks));
    updated.set(locaKey, newLoca);
    updated.set(hmtxKey, hmtx);
    updated.set(headKey, head);
    logs.push(`已直接修改 TrueType glyf 与 hmtx：调整 ${shiftByGid.size} 个标点`);
  }

  function processPingFang(bytes, opts) {
    const logs = [];
    const container = B.parseFontContainer(bytes);
    const updated = new Map();
    for (const [k, v] of container.uniqueTables.entries()) updated.set(k, v);

    const t0 = {};
    for (const e of container.subfonts[0].entries) t0[e.tag] = e.key;
    const isCFF = Boolean(t0['CFF ']);
    const isGlyf = Boolean(t0['glyf']);

    if (opts.scaleUPM && isGlyf) {
      scaleGlyfUPM(container, updated, t0, 1028, logs);
    } else if (opts.scaleUPM && isCFF) {
      logs.push('当前是 CFF 格式，暂不自动缩放 UPM（如遇 2 倍间距建议先用 TTF 源字体转换）');
    }

    if (opts.alignMode !== 'keep' || opts.widthMode !== 'keep') {
      if (isCFF) patchCFFPunct(updated, t0, opts, logs);
      else if (isGlyf) patchGlyfPunct(updated, t0, opts, logs);
    }

    const out = B.rebuildFontContainer(container, updated);
    const csumOk = B.calcChecksum(out) === 0xB1B0AFBA;
    logs.push(`整文件校验和：${csumOk ? '通过 (0xb1b0afba)' : '异常'}`);
    return { bytes: out, logs, checksumOk: csumOk };
  }

  global.PingFangTool = { inspectPingFang, processPingFang };
})(typeof window !== 'undefined' ? window : globalThis);
