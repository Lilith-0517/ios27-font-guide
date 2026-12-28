/* Surgical Apple ADTNumeric.ttc patcher (pure browser JS):
 * - User supplies their own Apple original ADTNumeric.ttc template (never hosted in repo)
 * - Preserves ALL 12 subfonts & ALL variable-font tables (fvar/STAT/HVAR/MVAR/meta/GSUB/GPOS/...)
 * - Replaces ONLY 0-9 and ':' outlines + hmtx
 * - Clears gvar variation deltas ONLY for those 11 replaced glyphs
 * - Recomputes maxp.maxPoints / maxp.maxContours & upgrades loca to long format 1
 */
(function (global) {
  'use strict';
  const B = global.FontBin;

  const CLOCK_CPS = [
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A,
  ];

  function inspectADT(bytes) {
    const c = B.parseFontContainer(bytes);
    const hasGvar = c.subfonts[0].entries.some(e => e.tag === 'gvar');
    const hasFvar = c.subfonts[0].entries.some(e => e.tag === 'fvar');
    return {
      isTTC: c.isTTC,
      numFonts: c.subfonts.length,
      hasGvar,
      hasFvar,
      sizeBytes: bytes.length,
      looksValid: c.isTTC && c.subfonts.length >= 10 && hasFvar && hasGvar,
    };
  }

  function zeroGvarGlyphs(gvarBuf, zeroSet) {
    const maj = B.u16(gvarBuf, 0);
    const min = B.u16(gvarBuf, 2);
    if (maj !== 1 || min !== 0) throw new Error(`不支持的 gvar 版本：${maj}.${min}`);
    const axisC = B.u16(gvarBuf, 4);
    const sharedTupleC = B.u16(gvarBuf, 6);
    const sharedTuplesOff = B.u32(gvarBuf, 8);
    const glyphC = B.u16(gvarBuf, 12);
    const flags = B.u16(gvarBuf, 14);
    const dataOff = B.u32(gvarBuf, 16);
    const isLong = (flags & 1) !== 0;

    const offs = [];
    for (let i = 0; i <= glyphC; i++) {
      offs.push(isLong ? B.u32(gvarBuf, 20 + i * 4) : B.u16(gvarBuf, 20 + i * 2) * 2);
    }
    const hdrOffsLen = 20 + (isLong ? 4 : 2) * (glyphC + 1);
    const middle = gvarBuf.subarray(hdrOffsLen, dataOff);

    const dataChunks = [];
    const newOffs = [];
    let cur = 0;
    for (let gid = 0; gid < glyphC; gid++) {
      newOffs.push(cur);
      if (!zeroSet.has(gid)) {
        const sl = gvarBuf.subarray(dataOff + offs[gid], dataOff + offs[gid + 1]);
        dataChunks.push(sl);
        cur += sl.length;
        if (!isLong && (cur % 2)) {
          dataChunks.push(new Uint8Array([0]));
          cur += 1;
        }
      }
    }
    newOffs.push(cur);

    const outHdr = new Uint8Array(hdrOffsLen);
    B.writeU16(outHdr, 0, maj);
    B.writeU16(outHdr, 2, min);
    B.writeU16(outHdr, 4, axisC);
    B.writeU16(outHdr, 6, sharedTupleC);
    B.writeU32(outHdr, 8, sharedTuplesOff);
    B.writeU16(outHdr, 12, glyphC);
    B.writeU16(outHdr, 14, flags);
    B.writeU32(outHdr, 16, dataOff);
    for (let i = 0; i <= glyphC; i++) {
      if (isLong) B.writeU32(outHdr, 20 + i * 4, newOffs[i]);
      else B.writeU16(outHdr, 20 + i * 2, newOffs[i] >>> 1);
    }
    return B.concatBytes([outHdr, middle, ...dataChunks]);
  }

  function extractClockGlyphsFromTTF(ttfBytes) {
    const c = B.parseFontContainer(ttfBytes);
    const t0 = {};
    for (const e of c.subfonts[0].entries) t0[e.tag] = e.key;
    if (!t0['glyf'] || !t0['loca']) {
      throw new Error('替换源必须是真正的 TrueType (.ttf，含 glyf 表)。请先在「英数生成」页转出 SFUI.ttf。');
    }
    const head = c.uniqueTables.get(t0['head']);
    const upm = B.u16(head, 18);
    if (upm !== 2048) {
      throw new Error(`源 SFUI.ttf 的 UPM 为 ${upm}（锁屏母版需要 UPM=2048）。请先在「英数生成」页重新生成。`);
    }
    const locFmt = B.i16(head, 50);
    const ng = B.u16(c.uniqueTables.get(t0['maxp']), 4);
    const nhm = B.u16(c.uniqueTables.get(t0['hhea']), 34);
    const oldLoca = c.uniqueTables.get(t0['loca']);
    const oldGlyf = c.uniqueTables.get(t0['glyf']);
    const hmtx = c.uniqueTables.get(t0['hmtx']);
    const cmapMap = B.readCmapMap(c.uniqueTables.get(t0['cmap']), CLOCK_CPS);

    const repl = new Map();
    for (const cp of CLOCK_CPS) {
      const gid = cmapMap.get(cp);
      if (!gid) throw new Error(`源 SFUI.ttf 缺少字符：${String.fromCharCode(cp)}`);
      const o1 = locFmt === 0 ? B.u16(oldLoca, gid * 2) * 2 : B.u32(oldLoca, gid * 4);
      const o2 = locFmt === 0 ? B.u16(oldLoca, (gid + 1) * 2) * 2 : B.u32(oldLoca, (gid + 1) * 4);
      const raw = oldGlyf.slice(o1, o2);
      const aw = B.u16(hmtx, Math.min(gid, nhm - 1) * 4);
      const lsb = B.i16(hmtx, Math.min(gid, nhm - 1) * 4 + 2);
      repl.set(cp, { raw, aw, lsb });
    }
    return repl;
  }

  function patchADTNumeric(appleBytes, sfuiBytes) {
    const logs = [];
    const replByCp = extractClockGlyphsFromTTF(sfuiBytes);
    const container = B.parseFontContainer(appleBytes);
    const updated = new Map();
    for (const [k, v] of container.uniqueTables.entries()) updated.set(k, v);

    let totalSlots = 0;
    for (let idx = 0; idx < container.subfonts.length; idx++) {
      const sf = container.subfonts[idx];
      const tmap = {};
      for (const e of sf.entries) tmap[e.tag] = e.key;
      if (!tmap['glyf'] || !tmap['gvar'] || !tmap['cmap']) {
        throw new Error(`第 ${idx} 个子字体缺少必要表（glyf / gvar / cmap），请确认选择的是苹果原版 ADTNumeric.ttc`);
      }

      const cmapMap = B.readCmapMap(updated.get(tmap['cmap']), CLOCK_CPS);
      const gidToRepl = new Map();
      for (const [cp, gid] of cmapMap.entries()) {
        if (replByCp.has(cp)) gidToRepl.set(gid, replByCp.get(cp));
      }

      const head = new Uint8Array(updated.get(tmap['head']));
      const locFmt = B.i16(head, 50);
      const ng = B.u16(updated.get(tmap['maxp']), 4);
      const nhm = B.u16(updated.get(tmap['hhea']), 34);
      const oldLoca = updated.get(tmap['loca']);
      const oldGlyf = updated.get(tmap['glyf']);
      const hmtx = new Uint8Array(updated.get(tmap['hmtx']));
      const locas = [];
      for (let i = 0; i <= ng; i++) {
        locas.push(locFmt === 0 ? B.u16(oldLoca, i * 2) * 2 : B.u32(oldLoca, i * 4));
      }

      const chunks = [];
      const newLocas = [];
      let cur = 0;
      let gxMin = 32767, gyMin = 32767, gxMax = -32768, gyMax = -32768;
      let advMax = 0, minLSB = 32767, minRSB = 32767, xMaxExt = -32768;
      let maxPts = 0, maxCnts = 0;

      for (let gid = 0; gid < ng; gid++) {
        newLocas.push(cur);
        let raw, aw, lsb;
        if (gidToRepl.has(gid)) {
          const r = gidToRepl.get(gid);
          raw = r.raw; aw = r.aw; lsb = r.lsb;
          if (gid < nhm) {
            B.writeU16(hmtx, gid * 4, aw);
            B.writeI16(hmtx, gid * 4 + 2, lsb);
          }
        } else {
          raw = oldGlyf.subarray(locas[gid], locas[gid + 1]);
          aw = B.u16(hmtx, Math.min(gid, nhm - 1) * 4);
          lsb = B.i16(hmtx, Math.min(gid, nhm - 1) * 4 + 2);
        }
        if (raw.length > 0) {
          const nc = B.i16(raw, 0);
          const x1 = B.i16(raw, 2), y1 = B.i16(raw, 4), x2 = B.i16(raw, 6), y2 = B.i16(raw, 8);
          gxMin = Math.min(gxMin, x1); gyMin = Math.min(gyMin, y1);
          gxMax = Math.max(gxMax, x2); gyMax = Math.max(gyMax, y2);
          advMax = Math.max(advMax, aw);
          minLSB = Math.min(minLSB, lsb);
          const gw = x2 - x1;
          minRSB = Math.min(minRSB, aw - lsb - gw);
          xMaxExt = Math.max(xMaxExt, lsb + gw);
          if (nc > 0) {
            const lastPt = B.u16(raw, 10 + (nc - 1) * 2) + 1;
            if (lastPt > maxPts) maxPts = lastPt;
            if (nc > maxCnts) maxCnts = nc;
          }
          const pad = B.pad4Len(raw.length);
          if (pad === raw.length) { chunks.push(raw); cur += raw.length; }
          else { const p = new Uint8Array(pad); p.set(raw); chunks.push(p); cur += pad; }
        }
      }
      newLocas.push(cur);

      const newLoca = new Uint8Array((ng + 1) * 4);
      for (let i = 0; i <= ng; i++) B.writeU32(newLoca, i * 4, newLocas[i]);

      B.writeI16(head, 36, gxMin); B.writeI16(head, 38, gyMin);
      B.writeI16(head, 40, gxMax); B.writeI16(head, 42, gyMax);
      B.writeI16(head, 50, 1); // long loca

      const hhea = new Uint8Array(updated.get(tmap['hhea']));
      B.writeU16(hhea, 10, advMax);
      B.writeI16(hhea, 12, minLSB);
      B.writeI16(hhea, 14, minRSB);
      B.writeI16(hhea, 16, xMaxExt);

      const maxp = new Uint8Array(updated.get(tmap['maxp']));
      B.writeU16(maxp, 6, Math.max(B.u16(maxp, 6), maxPts));
      B.writeU16(maxp, 8, Math.max(B.u16(maxp, 8), maxCnts));

      const zeroSet = new Set(gidToRepl.keys());
      const newGvar = zeroGvarGlyphs(updated.get(tmap['gvar']), zeroSet);

      updated.set(tmap['glyf'], B.concatBytes(chunks));
      updated.set(tmap['loca'], newLoca);
      updated.set(tmap['head'], head);
      updated.set(tmap['hhea'], hhea);
      updated.set(tmap['hmtx'], hmtx);
      updated.set(tmap['maxp'], maxp);
      updated.set(tmap['gvar'], newGvar);
      totalSlots += gidToRepl.size;
    }

    const out = B.rebuildFontContainer(container, updated);
    const csumOk = B.calcChecksum(out) === 0xB1B0AFBA;
    logs.push(`已完成 ${container.subfonts.length} 个子字体换芯（共替换 ${totalSlots} 个槽位）`);
    logs.push(`已清空对应槽位 gvar 旧偏移，并重算 maxp 最大点数限制`);
    logs.push(`整文件校验和：${csumOk ? '通过 (0xb1b0afba)' : '异常'}`);
    return { bytes: out, logs, checksumOk: csumOk };
  }

  global.ADTNumericTool = { inspectADT, patchADTNumeric };
})(typeof window !== 'undefined' ? window : globalThis);
