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
})();
