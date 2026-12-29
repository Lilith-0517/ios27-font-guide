(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  function fmtSize(n) {
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function readFileBytes(file) {
    return file.arrayBuffer().then(ab => new Uint8Array(ab));
  }

  function assertFontMagic(bytes, kind) {
    if (!bytes || bytes.length < 12) throw new Error('文件太小，不是有效的字体文件');
    const sig = window.FontBin.u32(bytes, 0);
    const isTTC = sig === 0x74746366;
    const isTTF = sig === 0x00010000 || sig === 0x74727565;
    const isOTF = sig === 0x4F54544F || sig === 0x74797031;
    if (kind === 'ttf' && !isTTF) {
      throw new Error('需要真 TrueType 格式的 SFUI.ttf（请先在「英数生成」页生成）');
    }
    if (kind === 'ttc' && !isTTC) {
      throw new Error('这不是 .ttc 字体集合文件（请选择苹果原版 ADTNumeric.ttc）');
    }
    if (!isTTC && !isTTF && !isOTF) {
      throw new Error('不是有效的字体文件（仅支持 .ttf / .otf / .ttc）');
    }
  }

  function showLog(el, lines, isErr) {
    el.className = 'log show' + (isErr ? ' err' : '');
    el.textContent = Array.isArray(lines) ? lines.join('\n') : String(lines);
  }

  function triggerDownload(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
  }

  // Tabs
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === btn));
      document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + target));
    });
  });

  // Segmented controls helper
  function bindSeg(id, initial, onChange) {
    let val = initial;
    const el = $(id);
    el.querySelectorAll('button').forEach(b => {
      b.addEventListener('click', () => {
        val = b.dataset.val;
        el.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
        if (onChange) onChange(val);
      });
    });
    return () => val;
  }

  // ================= Tab 1: PingFangUI.ttc =================
  let pfBytes = null, pfOut = null;
  const getAlign = bindSeg('pf-align', 'cn');
  const getWidth = bindSeg('pf-width', 'mid');

  $('pf-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    pfOut = null;
    $('pf-dl').style.display = 'none';
    $('pf-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('pf-pick').classList.add('has-file');
    try {
      pfBytes = await readFileBytes(f);
      assertFontMagic(pfBytes, 'any');
      const info = window.PingFangTool.inspectPingFang(pfBytes);
      $('pf-meta').className = 'meta show';
      $('pf-meta').innerHTML =
        `格式：<b>${info.format}</b> · 子字体：<b>${info.numFonts}</b> · 轮廓份数：<b>${info.uniqueOutlines}</b><br>` +
        `UPM：<b>${info.upm}</b> · 字形：<b>${info.numGlyphs.toLocaleString()}</b> · 检测到标点：<b>${info.punctFound}</b> / 21`;
      $('pf-scale').checked = info.isGlyf && info.upm >= 1800;
      $('pf-scale').disabled = !info.isGlyf;
      $('pf-run').disabled = false;
      $('pf-log').className = 'log';
    } catch (err) {
      pfBytes = null;
      $('pf-run').disabled = true;
      showLog($('pf-log'), '读取失败：' + (err.message || err), true);
    }
  });

  $('pf-run').addEventListener('click', () => {
    if (!pfBytes) return;
    $('pf-run').disabled = true;
    $('pf-run').textContent = '处理中…';
    setTimeout(() => {
      try {
        const res = window.PingFangTool.processPingFang(pfBytes, {
          scaleUPM: $('pf-scale').checked,
          alignMode: getAlign(),
          widthMode: getWidth(),
        });
        pfOut = res.bytes;
        showLog($('pf-log'), res.logs, !res.checksumOk);
        $('pf-dl').style.display = 'block';
      } catch (err) {
        showLog($('pf-log'), '处理失败：' + (err.message || err), true);
      } finally {
        $('pf-run').disabled = false;
        $('pf-run').textContent = '开始修正';
      }
    }, 30);
  });

  $('pf-dl').addEventListener('click', () => {
    if (pfOut) triggerDownload(pfOut, 'PingFangUI.ttc');
  });

  // ================= Tab 2: SFUI.ttf =================
  let sfuiSrcBytes = null, sfuiOut = null;

  $('sfui-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    sfuiOut = null;
    $('sfui-dl').style.display = 'none';
    $('sfui-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('sfui-pick').classList.add('has-file');
    try {
      sfuiSrcBytes = await readFileBytes(f);
      assertFontMagic(sfuiSrcBytes, 'any');
      $('sfui-run').disabled = false;
      $('sfui-log').className = 'log';
    } catch (err) {
      sfuiSrcBytes = null;
      $('sfui-run').disabled = true;
      showLog($('sfui-log'), '读取失败：' + (err.message || err), true);
    }
  });

  $('sfui-run').addEventListener('click', () => {
    if (!sfuiSrcBytes) return;
    $('sfui-run').disabled = true;
    $('sfui-run').textContent = '转换中…';
    setTimeout(() => {
      try {
        const res = window.SFUITool.convertToSFUI(sfuiSrcBytes);
        sfuiOut = res.bytes;
        showLog($('sfui-log'), res.logs, !res.checksumOk);
        $('sfui-dl').style.display = 'block';
      } catch (err) {
        showLog($('sfui-log'), '转换失败：' + (err.message || err), true);
      } finally {
        $('sfui-run').disabled = false;
        $('sfui-run').textContent = '生成 SFUI.ttf';
      }
    }, 30);
  });

  $('sfui-dl').addEventListener('click', () => {
    if (sfuiOut) triggerDownload(sfuiOut, 'SFUI.ttf');
  });

  // ================= Tab 3: ADTNumeric.ttc =================
  let adtAppleBytes = null, adtSfuiBytes = null, adtOut = null;

  function updateAdtReady() {
    $('adt-run').disabled = !(adtAppleBytes && adtSfuiBytes);
  }

  $('adt-apple-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    adtOut = null;
    $('adt-dl').style.display = 'none';
    $('adt-apple-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('adt-apple-pick').classList.add('has-file');
    try {
      adtAppleBytes = await readFileBytes(f);
      assertFontMagic(adtAppleBytes, 'ttc');
      const info = window.ADTNumericTool.inspectADT(adtAppleBytes);
      $('adt-meta').className = 'meta show';
      $('adt-meta').innerHTML =
        `子字体：<b>${info.numFonts}</b> · fvar：<b>${info.hasFvar ? '有' : '无'}</b> · gvar：<b>${info.hasGvar ? '有' : '无'}</b>` +
        (info.looksValid ? ' · <b>结构正常 ✓</b>' : ' · <b style="color:#c0392b">可能不是苹果原版母版</b>');
      $('adt-log').className = 'log';
    } catch (err) {
      adtAppleBytes = null;
      showLog($('adt-log'), '读取母版失败：' + (err.message || err), true);
    }
    updateAdtReady();
  });

  $('adt-sfui-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    adtOut = null;
    $('adt-dl').style.display = 'none';
    $('adt-sfui-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('adt-sfui-pick').classList.add('has-file');
    try {
      adtSfuiBytes = await readFileBytes(f);
      assertFontMagic(adtSfuiBytes, 'ttf');
      $('adt-log').className = 'log';
    } catch (err) {
      adtSfuiBytes = null;
      showLog($('adt-log'), '读取 SFUI.ttf 失败：' + (err.message || err), true);
    }
    updateAdtReady();
  });

  $('adt-run').addEventListener('click', () => {
    if (!adtAppleBytes || !adtSfuiBytes) return;
    $('adt-run').disabled = true;
    $('adt-run').textContent = '换芯中…';
    setTimeout(() => {
      try {
        const res = window.ADTNumericTool.patchADTNumeric(adtAppleBytes, adtSfuiBytes);
        adtOut = res.bytes;
        showLog($('adt-log'), res.logs, !res.checksumOk);
        $('adt-dl').style.display = 'block';
      } catch (err) {
        showLog($('adt-log'), '处理失败：' + (err.message || err), true);
      } finally {
        $('adt-run').disabled = false;
        $('adt-run').textContent = '生成 ADTNumeric.ttc';
      }
    }, 30);
  });

  $('adt-dl').addEventListener('click', () => {
    if (adtOut) triggerDownload(adtOut, 'ADTNumeric.ttc');
  });

  // ================= Tab 4: SFProRoundedStatusBar.ttf =================
  let batAppleBytes = null, batSfuiBytes = null, batOut = null;

  function updateBatReady() {
    $('bat-run').disabled = !(batAppleBytes && batSfuiBytes);
  }

  $('bat-apple-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    batOut = null;
    $('bat-dl').style.display = 'none';
    $('bat-apple-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('bat-apple-pick').classList.add('has-file');
    try {
      batAppleBytes = await readFileBytes(f);
      assertFontMagic(batAppleBytes, 'ttf');
      const info = window.StatusBarTool.inspectStatusBar(batAppleBytes);
      $('bat-meta').className = 'meta show';
      $('bat-meta').innerHTML =
        `表数：<b>${info.numTables}</b> · 字形：<b>${info.numGlyphs}</b> · UPM：<b>${info.upm}</b><br>` +
        `fvar：<b>${info.hasFvar ? '有' : '无'}</b> · gvar：<b>${info.hasGvar ? '有' : '无'}</b>` +
        (info.looksValid ? ' · <b>结构正常 ✓</b>' : ' · <b style="color:#c0392b">可能不是苹果原版母版</b>');
      $('bat-log').className = 'log';
    } catch (err) {
      batAppleBytes = null;
      showLog($('bat-log'), '读取母版失败：' + (err.message || err), true);
    }
    updateBatReady();
  });

  $('bat-sfui-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    batOut = null;
    $('bat-dl').style.display = 'none';
    $('bat-sfui-name').textContent = `${f.name}（${fmtSize(f.size)}）`;
    $('bat-sfui-pick').classList.add('has-file');
    try {
      batSfuiBytes = await readFileBytes(f);
      assertFontMagic(batSfuiBytes, 'ttf');
      $('bat-log').className = 'log';
    } catch (err) {
      batSfuiBytes = null;
      showLog($('bat-log'), '读取 SFUI.ttf 失败：' + (err.message || err), true);
    }
    updateBatReady();
  });

  $('bat-run').addEventListener('click', () => {
    if (!batAppleBytes || !batSfuiBytes) return;
    $('bat-run').disabled = true;
    $('bat-run').textContent = '换芯中…';
    setTimeout(() => {
      try {
        const res = window.StatusBarTool.patchStatusBar(batAppleBytes, batSfuiBytes);
        batOut = res.bytes;
        showLog($('bat-log'), res.logs, !res.checksumOk);
        $('bat-dl').style.display = 'block';
      } catch (err) {
        showLog($('bat-log'), '处理失败：' + (err.message || err), true);
      } finally {
        $('bat-run').disabled = false;
        $('bat-run').textContent = '生成 SFProRoundedStatusBar.ttf';
      }
    }, 30);
  });

  $('bat-dl').addEventListener('click', () => {
    if (batOut) triggerDownload(batOut, 'SFProRoundedStatusBar.ttf');
  });
})();
