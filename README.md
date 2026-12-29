# iOS 27 全局字体定制完整流程指南

> **手机网页版工具**：**[https://lilith-0517.github.io/ios27-font-guide/](https://lilith-0517.github.io/ios27-font-guide/)**（纯本地浏览器处理，免开电脑）  
> **测试**：Lilith  
> **作者**：Gemini  
> **更新日期**：2026-12-29
>
> **适用场景**：把自定义圆体/中文字体做成完整的四件套（**中文 + 英数 + 锁屏时间 + 状态栏电池**），解决缺字、2 倍大间距、标点位置偏高/过宽、英数无法应用、锁屏变 `[?]`、状态栏电池数字不变等所有常见问题。
>
> **实测环境**：`iPhone 17 Pro / iOS 27.2.1`（2026-12-27 ~ 2026-12-29 完整排坑记录）。

---

## 目录

- [一、先搞清四个文件各管什么](#一先搞清四个文件各管什么)
- [二、第 0 步：挑源字体的 4 个避坑标准](#二第-0-步挑源字体的-4-个避坑标准)
- [三、中文全局字体 `PingFangUI.ttc` 完整流程](#三中文全局字体-pingfanguittc-完整流程)（含 [4 大坑与修法](#必知-4-大坑与修法)）
- [四、英数全局字体 `SFUI.ttf` 完整流程](#四英数全局字体-sfuittf-完整流程)
- [五、锁屏时间 `ADTNumeric.ttc` 完整流程](#五锁屏时间-adtnumericttc-完整流程)
- [六、状态栏电池字体 `SFProRoundedStatusBar.ttf` 完整流程](#六状态栏电池字体-sfproroundedstatusbarttf-完整流程)
- [七、打包验收清单（每次改完必跑）](#七打包验收清单每次改完必跑)
- [八、排错速查表](#八排错速查表)
- [九、常用在线转换工具汇总](#九常用在线转换工具汇总)
- [十、两种导入方式、iOS 路径与 Lara 入口速查](#十两种导入方式ios-路径与-lara-入口速查)
- [十一、仓库脚本一览（零第三方依赖）](#十一仓库脚本一览零第三方依赖)

---

## 一、先搞清四个文件各管什么

iOS 27 的界面文字由 **4 个彼此独立的系统字体文件** 负责，缺哪个哪块就不变：

| 文件名 | 负责范围 | 原版特征（macOS / iOS 参考） | 实测成品体积 |
|---|---|---|---|
| `PingFangUI.ttc` | 中文、日文假名/汉字、中文标点 | `ttcf v2.0`，`UPM = 1028`，中文宽 `1000` | ~15.7 MB |
| `SFUI.ttf` | 英文、数字、西文符号 | 真 TrueType（`0x00010000` / `glyf`），`UPM = 2048`，含 `fvar` 4 轴 / 46 `.SFUI-*` 实例 | **~47 KB** |
| `ADTNumeric.ttc` | 锁屏时间（含单行小时间） | `ttcf v2.0`，12 子字体，`fvar` 可变字重（1,053 实例） | **3.22 MB** |
| `SFProRoundedStatusBar.ttf` | 状态栏电池数字（`0–9`、`+`） | 真 TrueType（`0x00010000` / `glyf`），`UPM = 2048`，含 `fvar` 2 轴（`wght`/`wdth`）+ `gvar`（23 表） | **~80 KB** |

---

## 二、第 0 步：挑源字体的 4 个避坑标准

换源字体前先检查这 4 项，能省掉一半返工：

1. **看字库覆盖（经常刷日推必查）**
   - 很多「简繁中文字库」虽然有中文 `据`，但缺日文独有新字体汉字（实测缺：`拠 図 気 読 駅 辺 発 働`），在实际应用中会变 `⊠` 方框。
   - **推荐的开源字体**（均已在 macOS CoreText 校验简繁日字符覆盖全、`UPM = 1000`；其中 **源泉圆体 v2 TW** 与 **漓雨手书** 已完成 iPhone 真机实测）：
     - **源泉圆体 v2 TW**（[ButTaiwan/gensen-font](https://github.com/ButTaiwan/gensen-font)）：`37,634` 字，`.otf`，圆角细腻（**已真机实测**）；`TW` 版默认**标点上下居中**，且个别字偏港台写法。
     - **漓雨手书**（[InkPantherType/LiyuShoushu](https://github.com/InkPantherType/LiyuShoushu)）：`18,828` 字，`.ttf`，成熟潇洒手写/行楷风、英数带衬线小脚（**已纯手机网页工具真机实测**）。
     - **资源圆体 CN**（[CyanoHao/Resource-Han-Rounded](https://github.com/CyanoHao/Resource-Han-Rounded)）：`31,032` 字，`.ttf`，大陆简体字形习惯（仅桌面字库校验，未真机实测）。
     - **小赖字体**（[lxgw/kose-font](https://github.com/lxgw/kose-font)）：`44,917` 字，`.ttf`，偏可爱手写风（仅桌面字库校验，未真机实测）。
2. **看原生 `UPM`（网格基准）**
   - 原生 `UPM = 1000` 的字体直接转 `PingFangUI.ttc` 间距最接近苹果原版 `1028`（仅差 2.7%）。
   - 如果源字体是 `UPM = 2048`（很多中文 `.ttf` 是这样），转出来会触发 **2 倍大间距**（见第三节）。
3. **看文件格式（`.ttf` vs `.otf`）**
   - 中文 `PingFangUI.ttc` 两种都能用。
   - 英数 `SFUI.ttf` **必须是真正的 TrueType `.ttf`（`glyf` 轮廓）**，不能拿 `.otf` 直接改后缀。
4. **看字重数量（想要系统粗体生效必看）**
   - 只传 1 个常规体（`R`）+「全局统配」→ 整个系统粗体文本会失效。
   - 想保留中文粗细层次 → 准备 `R`（常规）+ `M`（中黑）或 `B`（粗体），在转换网站选「粗细分离」（注意每多 1 个字重体积大约多 15 MB）。

---

## 三、中文全局字体 `PingFangUI.ttc` 完整流程

### 标准操作
1. 打开 [ifont.sign.lc](https://ifont.sign.lc/)，导入源字体。
2. 参数设置：
   - 映射配置：只要单一字重选 **「全局统配」**；要中文粗细层次则多选 `R + M/B` 选 **「粗细分离」**。
   - 兼容配置：**`iOS 18-26`**
   - 输出格式：**`TTC`**
3. 点 `START` 导出 `PingFangUI.ttc`。

### 必知 4 大坑与修法

#### 坑 1：中文字间距拉宽约 2 倍
- **原因**：源字体 `UPM = 2048`，而苹果原版 `PingFangUI.ttc` 是 `UPM = 1028`（`2048 ÷ 1028 = 1.992`）。网站默认沿用 `2048` 网格，导致 iOS 按原版基准算前进宽度时刚好翻倍；网页里的「字体行距」只调上下行高，调不了左右字距。
- **修法**：把整份 TrueType 版 `PingFangUI.ttc` 的 `head`、`hhea`、`hmtx`、`glyf`、`loca`、`OS/2`、`post` 同步按 `1028 / 2048` 缩放并重算校验和：
  ```bash
  python3 scripts/scale_ttc_upm.py PingFangUI.ttc PingFangUI-1028.ttc
  ```

#### 坑 2：标点上下居中（常见于 `TW` / 港台字库）
- **原因**：台湾繁体规范把 `，。、` 放在格子正中间（如 `GenSenRounded2TW` 的 `，`: `y=[196, 530], x=[404, 591]`，四周各空约 400）。
- **修法**：将 `，。、` 往左下移动（大陆简体位置）。实测最舒服的偏移（基于 `UPM = 1000`）：
  - `，`: `dx = -304, dy = -300`
  - `。`: `dx = -251, dy = -265`
  - `、`: `dx = -272, dy = -275`
  - `；`: `dx = -295, dy = 0`；`：`: `dx = -304, dy = 0`；`！`: `dx = -316, dy = 0`；`？`: `dx = -178, dy = 0`

#### 坑 3：改了 `GPOS kern` 在 Mac 正常，在 iOS 上完全没生效
- **原因**：iOS 中文界面直接忽略了 `GPOS kern` 对全角中文标点的位置/前进宽度调整。
- **修法**：**不要靠 `GPOS kern`**，直接把位移和宽度写进真实字形数据：
  - `OTF (CFF)` 格式的 TTC：修改每个标点 Type 2 charstring 开头的第一个 `rmoveto(x0, y0)` + `hmtx` 真实字宽，并同步更新 `TopDICT` 里 `FDArray` 的 4 字节偏移。
    ```bash
    python3 scripts/patch_cff_punct.py PingFangUI.ttc mid PingFangUI-mid-cn.ttc
    # 可选档位: wide / mid / tight
    ```
  - `TTF (glyf)` 格式的 TTC：直接修改 `glyf` 顶点坐标 + `hmtx`：
    ```bash
    python3 scripts/tighten_punct_ttc.py PingFangUI-1028.ttc PingFangUI-1028-punct.ttc
    ```
  > 注：`patch_cff_punct.py` 和 `tighten_punct_ttc.py` 内置的是对应字体的 GID，换其他源字体时请先核对一下新字体的 `cmap` 编号。

#### 坑 4：多次切换 `PingFangUI.ttc` 后，主屏已有中文和底部「搜索」胶囊卡死在旧字体
- **现象**：切换 2 次以上不同的自定义 `PingFangUI.ttc` 后，App 内、状态栏、日历图标里的「周一」以及新建文件夹名称都正常显示当前新字体，但主屏已有的中文图标名和底部「搜索」胶囊仍卡死在旧自定义字体上（且常按默认/偏小字号与偏大/粗体分两档锁定）；注销、重启、改字号、开关粗体、切换语言均无法清除；「一键恢复」可正常回到原版苹方，但只要再套用任意自定义 TTC 又会立刻跳回旧字体。
- **原因**：SpringBoard 通过 `SBIconLabelImageCache` / `PosterLegibilityKit` / `BSUIMappedImageCache`，把主屏渲染过的文字标签以 `.cpbitmap` 位图持久化保存在 `/var/mobile/Library/Caches/MappedImageCache/` 下。现有工具（白衣「全局字体」、`lara-f2`）的清缓存只 `kill` 了 `fontd` / `fontservicesd` / `fontd2`，未删除这些磁盘目录；而 `ifont.sign.lc` 生成的不同自定义 TTC 容易算出相同的度量哈希与缓存键，导致跨字体、跨重启直接命中旧 `.cpbitmap`。
- **修法（`iPhone 17 Pro / iOS 27.2.1` 真机实测有效）**：
  1. 在 `Lara` 中完成漏洞利用与 **SBX 沙盒逃逸**，打开内置文件管理器进入 `/var/mobile/Library/Caches/MappedImageCache/`。
  2. **仅删除**以下前缀开头的子目录（**不要删**同级的 `Wallpaper`、`ComplicationSnapshotServiceDefaultCache` 等其他缓存）：
     - `com.apple.springboard-ContentCache_*`
     - `com.apple.springboard-LegibilityCache_*`
     - `PosterLegibilityKit-*`（如有）
  3. 回到首页执行 **注销设备（Respring）**，主屏全部旧图标名与底部「搜索」胶囊即刻刷新为当前新字体。
  > 已向上游提交功能追踪：[Ping-2o/lara-f2#190](https://github.com/Ping-2o/lara-f2/issues/190)。

#### 标点间距黄金参数表（`UPM = 1000`）
| 档位 | `，` / `、` / `；` / `：` / `！` 宽 | `。` 宽 | `？` 宽 | 括号 `（）「」【】『』〈〉〔〕` | 观感 |
|---|---|---|---|---|---|
| `wide`（原全角） | `1000` | `1000` | `1000` | `1000` | 偏宽，大于 1 个字，`」。` 有大空隙 |
| **`mid`（最推荐）** | **`760`** | **`800`** | **`840`** | **`638–743`** | **视觉约 1 个字宽，最均衡耐看** |
| `tight`（紧凑） | `428–537` | `584` | `720` | `428–603` | 接近半角紧凑风 |

---

## 四、英数全局字体 `SFUI.ttf` 完整流程

### 常见翻车原因（提示「部分字体未能应用」）
直接把 `GenSenRounded2TW-R.otf` 丢进 `ifont.sign.lc` 选 `TTF` 导出时，会出现 3 个硬伤：
1. **假 TTF**：文件头仍是 `0x4f54544f`（`OTTO / CFF`），不是真正的 TrueType `glyf`（`0x00010000`）。
2. **体积过大**：保留了 3.7 万个汉字，体积高达 **15.43 MB**（苹果原版 `SFNS.ttf` 才 `7.5 MB`，`2,943` 字形）。
3. **名称表不对**：仍叫 `GenSenRounded2TW-R`。

### 正确做法（二选一）
- **方案 A（保持源字体英数字形，单字重）**：
  1. 用 Apple CoreText 读取源字体的 `CGPath` 轮廓，只保留 **ASCII + Latin-1 + 常用符号**（共 ~236 个字符）。
  2. 将三次贝塞尔曲线（`CFF`）细分转为二次贝塞尔（`glyf`），**反转轮廓绕向**（PostScript CCW → TrueType CW）。
  3. 缩放到 **`UPM = 2048`**，写 11 表 TrueType `.ttf`（`0x00010000`）：**必须保留 `fvar`（4 轴 `opsz/GRAD/YAXS/wght`、46 个 `.SFUI-*` 字重实例）和 `System Font` / `.SFUI-Regular` 名称表**，否则 iOS 27 系统界面会跳过自定义字形并回退到细体苹方英数；重算整文件校验和 `0xB1B0AFBA`。
  4. **直接用手机网页工具 [iOS 27 字体工具箱](https://lilith-0517.github.io/ios27-font-guide/)「英数生成」页即可一键产出（~47 KB，已内置 `fvar` 46 实例与 `GDEF` 异常表剥离，真机实测通过）**；桌面端参考脚本：
     ```bash
     swift scripts/otf_subset_to_ttf.swift GenSenRounded2TW-R.otf SFUI.ttf
     ```
- **方案 B（想要英数也支持系统粗细可变变化）**：
  - 直接使用 macOS 自带的苹果圆体 `/System/Library/Fonts/SFNSRounded.ttf`（**1.70 MB**，真 TrueType + 原生 `fvar` 可变字重轴，`UPM = 2048`），改名成 `SFUI.ttf` 使用。

---

## 五、锁屏时间 `ADTNumeric.ttc` 完整流程

### 为什么从零拼装或用默认网页模板会变 `[?]`
1. **从零拼装简化版 `.ttc` 必挂**：即使子字体名和 `0–9:` 的 GID 槽位完全抄对，只要少了苹果原版里的可变字重骨架（`fvar`、`STAT`、`gvar`、`HVAR`、`MVAR`、`meta`），iOS 27 锁屏就会显示 5 个 `[?]`。
2. **在线工具默认模板太旧**：`ios-font-replace-original/lockscreen/` 内置的默认 `ADTTime.ttc` 是 **iOS 16–18 的 8 个旧子字体**（`.NewYorkTime-*` 等），对不上 iOS 27 的 12 个 `ADTNumeric` 子字体；而且该网页 JS 不处理 `gvar`。

### 唯一稳妥做法：「苹果原版微创换芯」
1. 拿 **Mac 自带原版 `/System/Library/Fonts/ADTNumeric.ttc`**（3.4 MB，12 个子字体，1,053 个可变实例）做母版。
2. **其他所有系统表一个字节不动**（`fvar`、`STAT`、`HVAR`、`MVAR`、`VVAR`、`GDEF`、`GPOS`、`GSUB`、`meta`、`name`、`post`、`OS/2`、`cmap`、`vhea`、`vmtx`、`avar`）。
3. 遍历全部 12 个子字体，只从 `cmap` 找到 **`0–9` 和 `:`** 共 11 个槽位，替换成 `SFUI.ttf` 里的 TrueType 轮廓，并同步更新 `hmtx`。
4. **必做 1 — 清空 `gvar` 旧偏移**：把这 11 个被替换 GID 对应的 `gvar` 变形数据清空（`offset[gid+1] = offset[gid]`），保留其余字形偏移不动，防止新旧点数冲突。
5. **必做 2 — 更新 `maxp.maxPoints` 与 `maxp.maxContours`**：否则点数多一点的字（实测 `.NewYorkSoftNumeric-Light` 的 **`3` 和 `8`**）会被 CoreText 直接吞掉变空白。
6. **必做 3 — `loca` 升为 long 格式（`indexToLocFormat = 1`）**，防止新轮廓变长后短偏移溢出。
7. 重算每个表和整文件校验和（`0xB1B0AFBA`），导出为 `ADTNumeric.ttc`：
   ```bash
   python3 scripts/patch_adtnumeric.py SFUI.ttf ADTNumeric.ttc
   ```

---

## 六、状态栏电池字体 `SFProRoundedStatusBar.ttf` 完整流程

### 为什么改完 `SFUI.ttf` 状态栏电池数字不变
iOS 27 把状态栏电池百分比数字独立到了 `UIKitCore.framework` 里的私有可变字体 `SFProRoundedStatusBar.ttf`（不在 `/System/Library/Fonts/` 下；实测 iOS 26.5 无此文件）。原版文件共 `88,412` 字节、`96` 个字形、`23` 张系统表，内置 `fvar` 双轴（`wght` 字重 `1–1000`、`wdth` 字宽 `60–100`）、`gvar`、`HVAR`，以及状态栏专用的 `A.sc–Z.sc` 小大写字母和 `5G UC/UW` 符号（`U+F798` / `U+F799`）。直接拿普通字体改名覆盖会导致字族名/可变轴不匹配或状态栏异常。

### 稳妥做法：同样走「苹果原版微创换芯」
1. **获取原版母版 `SFProRoundedStatusBar.ttf`**（二选一，保存一份即可长期复用）：
   - **手机端（Lara）**：完成 SBX 沙盒逃逸后，用 Lara 内置文件管理器进入 `/System/Library/PrivateFrameworks/UIKitCore.framework/`，导出原版 `SFProRoundedStatusBar.ttf`。
   - **电脑端（macOS）**：若装有 Xcode 的 iOS 27 Simulator 运行时，脚本会自动从挂载镜像中定位原版 `SFProRoundedStatusBar.ttf`。
2. **微创替换 `0–9` 与 `+` 共 11 个槽位**：
   - 保留原版全部 23 张系统表（`name`、`fvar`、`STAT`、`HVAR`、`MVAR`、`VVAR`、`GDEF`、`GPOS`、`GSUB`、`meta`、`post`、`OS/2`、`cmap`、`trak`、`vhea`、`vmtx`）以及 `A–Z`、`a–z`、`:`、`5G UC/UW` 等所有非电池字形不动。
   - 仅把上一步生成的 `SFUI.ttf`（`UPM = 2048`）里的 `0–9` 与 `+`（对应原版 GID `54–63`、`67`；原版 `cmap` 本身不含 `%`）的 `glyf` 轮廓和 `hmtx` 字宽替换进去。
   - **清空对应 11 个 GID 的 `gvar` 变形数据**，避免系统在粗体或三位数 `100` 压缩字宽时把苹果旧点位偏移套到新轮廓上导致变形/崩溃。
   - 重算 `head`、`hhea`、`maxp`、`loca` 与整文件校验和（`0xB1B0AFBA`）。成品体积约 **79.8 KB**（81,700 字节），比原版（86.3 KB / 88,412 字节）更小，直接适配 Lara 覆盖。
3. **生成方式（手机 / 电脑均可）**：
   - **手机网页端**：打开 [iOS 27 字体工具箱](https://lilith-0517.github.io/ios27-font-guide/) 切到 **「电池换芯」** 页，依次选择原版 `SFProRoundedStatusBar.ttf` 母版与 `SFUI.ttf` 即可一键下载。
   - **电脑命令行**：
     ```bash
     # macOS 已装 iOS 27 Simulator 运行时可自动找母版：
     python3 scripts/patch_statusbar_battery.py SFUI.ttf SFProRoundedStatusBar.ttf
     # 或手动指定从手机导出的原版母版：
     python3 scripts/patch_statusbar_battery.py SFUI.ttf SFProRoundedStatusBar.ttf orig_SFProRoundedStatusBar.ttf
     ```
4. **通过 Lara 应用（`iPhone 17 Pro / iOS 27.2.1` 真机实测通过）**：
   - 在 Lara 中进入 **调整 → 系统 → 自定义覆盖**，目标路径填写 `/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf`，导入生成好的 `SFProRoundedStatusBar.ttf`，回首页执行 **注销设备（Respring）** 即刻生效。

---

## 七、打包验收清单（每次改完必跑）

1. **校验整文件校验和**（必须等于 `0xb1b0afba`）：
   ```bash
   python3 -c "
   import struct, sys
   d = open(sys.argv[1], 'rb').read()
   p = d + b'\x00' * ((4 - len(d) % 4) % 4)
   s = sum(w for (w,) in struct.iter_unpack('>I', p)) & 0xFFFFFFFF
   print(hex(s), 'OK:', s == 0xB1B0AFBA)
   " 你的字体文件
   ```
2. **用 macOS CoreText 检查能否加载全部子字体**：
   - `PingFangUI.ttc` → 应加载 `232` 个子字体
   - `ADTNumeric.ttc` → 应加载 `1,053` 个可变实例描述符
   - `SFProRoundedStatusBar.ttf` → 应完整加载 `96` 个字形，且在 `wght=400/700/900`、`wdth=60/100` 下 `0–9`、`+` 均有有效路径、无重叠裁切
   - **一定要渲染一张 PNG 亲眼看**：重点看 `3 / 8` 有没有被 `maxp` 吞掉、标点有没有靠左下、有没有出现 `⊠`。
3. **测试标点时必须关掉 GPOS 直画**（用 `CTFontDrawGlyphs`），否则 Mac 上看着对了、iOS 上可能根本没动。
4. **手机导入前检查**：
   - 四个文件放「文件」App 的同一个文件夹，名字分别叫 `PingFangUI.ttc`、`SFUI.ttf`、`ADTNumeric.ttc`、`SFProRoundedStatusBar.ttf`（避免留旧的同名测试文件混选）。
   - 覆盖新文件后回到 Lara 首页执行注销（Respring）。

---

## 八、排错速查表

| 手机上看到的现象 | 真实原因 | 解决方式 |
|---|---|---|
| 中文字间距宽得像 2 倍 | 源字体 `UPM = 2048`，系统按 `1028` 算宽 | 用 `scripts/scale_ttc_upm.py` 缩放到 `1028` |
| 部分日文汉字出现 `⊠` 方框 | 简繁字库缺日文新字体（`拠図気読駅辺発働`） | 换资源圆体 CN / 源泉圆体 v2 / 小赖字体 |
| 标点改完了 Mac 对、手机仍居中 | 只改了 `GPOS kern`，iOS 中文忽略了 | 用 `scripts/patch_cff_punct.py` 直接改 `CFF` 轮廓 + `hmtx` |
| `，。` 后面空隙比一个字还大 | 全角宽 `1000` + 前后字边留白 | 用 `mid` 参数（`，/、=760`，`。=800`，括号 `655–743`） |
| 在白衣「全局字体」App 中提示「部分字体未能应用：`SFUI.ttf`」 | 假 TTF（`CFF` 改后缀）或塞满汉字体积太大 | 用网页工具「英数生成」页抽纯英数转真 TTF |
| 英数导入无报错，但系统粗体消失、仍显示细体无衬线（像苹方英文） | 精简版 `SFUI.ttf` 缺少 `fvar`（4 轴 / 46 实例）或 `name` 表不是 `System Font` / `.SFUI-Regular` | 刷新网页工具重新生成 `SFUI.ttf`（已内置 `fvar` 与 `.SFUI-*` 名称表） |
| 锁屏时间变成 `[?][?][?][?][?]` | 缺 `fvar`/`gvar` 或误用了旧 `ADTTime.ttc` 模板 | 用 `scripts/patch_adtnumeric.py` 在原版 3.4 MB `ADTNumeric.ttc` 上换芯 |
| 锁屏时间里 `3`、`8` 变空白消失（电脑端预览校验时出现） | `maxp.maxPoints / maxContours` 溢出 | 同步重算更新 `maxp` |
| 改完后系统「粗体文本」无效 | 只传了常规体 `R`（全局统配）或静态 `SFUI.ttf` | 中文改用 `R + M/B` 粗细分离；英数改用 `SFNSRounded.ttf` |
| 多次切换 `PingFangUI.ttc` 后，主屏旧图标名与底部「搜索」胶囊卡死在旧字体（App 内和新建文件夹正常） | SpringBoard 磁盘持久化 `.cpbitmap` 缓存撞键，重启与只杀 `fontd` 均无法清除 | 沙盒逃逸后删除 `/var/mobile/Library/Caches/MappedImageCache/` 下的 `com.apple.springboard-ContentCache_*`、`com.apple.springboard-LegibilityCache_*`（及 `PosterLegibilityKit-*`）并注销（详见第三节坑 4） |
| 改完 `SFUI.ttf` 后状态栏电池百分比数字仍为系统默认 | iOS 27 状态栏电池数字使用独立的 `UIKitCore.framework/SFProRoundedStatusBar.ttf` | 用网页工具「电池换芯」页或 `scripts/patch_statusbar_battery.py` 生成后，在 Lara「自定义覆盖」填入 `/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf` 并注销 |

---

## 九、常用在线转换工具汇总

| 用途 | 在线工具 | 实测备注 |
|---|---|---|
| 全局中文 `PingFangUI.ttc` | [ifont.sign.lc](https://ifont.sign.lc/) | 选 `iOS 18-26` + `TTC`；没有 `UPM`/左右字距调节，遇 2 倍间距或标点居中/过宽再用本仓库脚本修 |
| 英数 `SFUI.ttf` | [ios-font-replace-original](https://chenyuyuan20060417a.github.io/ios-font-replace-original/) | 若源字体是 `.otf` 中文字体，建议改用 `scripts/otf_subset_to_ttf.swift` 抽纯英数转真 TrueType |
| 锁屏时间 `ADTNumeric.ttc` | [ios-font-replace-original/lockscreen](https://chenyuyuan20060417a.github.io/ios-font-replace-original/lockscreen/) | 网页默认内置旧版 8 子字体 `ADTTime.ttc` 且不处理 `gvar`；**iOS 27 推荐用 `scripts/patch_adtnumeric.py` 在 Mac 原版模板上换芯** |

---

## 十、两种导入方式、iOS 路径与 Lara 入口速查

### 1. 两种导入工具对比

* **方式一：白衣「全局字体」App（省事）**
  * 不用手动填路径，把 `PingFangUI.ttc`、`SFUI.ttf`、`ADTNumeric.ttc` 放同一个文件夹一起勾选导入即可（来源：公众号「白衣的美化」）。
* **方式二：Lara（需要手动填路径，点代码块右上角一键复制）**
  * **锁屏路径**：
    ```text
    /System/Library/Fonts/Core/ADTNumeric.ttc
    ```
  * **英数路径**（与锁屏同目录）：
    ```text
    /System/Library/Fonts/Core/SFUI.ttf
    ```
  * **全局字体路径**：
    ```text
    /System/Library/PrivateFrameworks/FontServices.framework/CorePrivate/PingFangUI.ttc
    ```
  * **状态栏电池路径**：
    ```text
    /System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf
    ```
  * *(区分提醒：上面四个是手机端 **iOS** 的目标路径；在 **macOS** 电脑上提取原版母版时，锁屏和中文位于 `/System/Library/Fonts/ADTNumeric.ttc` 和 `/System/Library/PrivateFrameworks/FontServices.framework/Resources/Reserved/PingFangUI.ttc`，电池母版位于 Xcode iOS 27 Simulator 运行时镜像内或由手机端 Lara 文件管理器导出，别搞混。)*

### 2. Lara 菜单入口速查

前置：首页先完成 `运行漏洞利用`、`获取 Kernelcache` 等初始化步骤，再按下面顺序操作：

| 步骤 | Lara 菜单位置 | 对应文件 / 动作 |
|---|---|---|
| 1 | **调整 → 系统 → 自定义覆盖** | 分别填入上面四个路径，依次导入锁屏 **`ADTNumeric.ttc`**、英数 **`SFUI.ttf`**、中文全局 **`PingFangUI.ttc`** 与状态栏电池 **`SFProRoundedStatusBar.ttf`** |
| 2 | **内置文件管理器**（导出电池母版 / 清理主屏残留旧中文缓存） | 需先完成 SBX 沙盒逃逸：导出原版电池母版可前往 `/System/Library/PrivateFrameworks/UIKitCore.framework/SFProRoundedStatusBar.ttf`；清理主屏旧中文缓存前往 `/var/mobile/Library/Caches/MappedImageCache/`，只删除 `com.apple.springboard-ContentCache_*`、`com.apple.springboard-LegibilityCache_*`（及 `PosterLegibilityKit-*`） |
| 3 | 回到首页 **「操作 → 注销设备」** | 刷新桌面与系统界面，使字体生效 |

> [!TIP]
> 实测（`iPhone 17 Pro / iOS 27.2.1`）：**`调整 → 用户界面 → 字体覆盖`** 页面在多个 Lara 版本中都容易卡死崩溃，直接全部走 **`自定义覆盖`** 填路径更稳。

> [!NOTE]
> **稳定性记录（实测）**：在 `iPhone 17 Pro / iOS 27.2.1` 上：
> - **2026-12-27**：`lara-f2` `v1.0.20` 与 `v1.0.21` 改字体后约 10–20 秒会崩溃重启并回退默认字体。
> - **2026-12-28 ~ 2026-12-29**：更新到 `lara-f2` **`v1.0.31`** 后连续两天多次换字体实测均稳定无崩溃。

---

## 十一、仓库脚本一览（零第三方依赖）

全部仅依赖 macOS 自带 `python3` 和 `swift`：

- [`scripts/scale_ttc_upm.py`](scripts/scale_ttc_upm.py) — TrueType `PingFangUI.ttc` 缩放 `UPM 2048 → 1028`
- [`scripts/tighten_punct_ttc.py`](scripts/tighten_punct_ttc.py) — TrueType `PingFangUI.ttc` 收紧 21 个全角标点
- [`scripts/patch_cff_punct.py`](scripts/patch_cff_punct.py) — `CFF` 版 `PingFangUI.ttc` 直改标点位置与字宽（绕开 iOS 忽略 `GPOS kern`）
- [`scripts/otf_subset_to_ttf.swift`](scripts/otf_subset_to_ttf.swift) — 从 `.otf` 抽纯英数符号真转为 `~50 KB` 的 `SFUI.ttf`
- [`scripts/patch_adtnumeric.py`](scripts/patch_adtnumeric.py) — 在苹果原版 `ADTNumeric.ttc` 上安全替换 `0–9` 和 `:`（含 `gvar` 清理与 `maxp` 修正）
- [`scripts/patch_statusbar_battery.py`](scripts/patch_statusbar_battery.py) — 在苹果原版 `SFProRoundedStatusBar.ttf` 上安全替换 `0–9` 和 `+`（含 `gvar` 清理与 `maxp` 修正）

> [!TIP]
> 以后想一键换全新一套字体，按这个固定顺序走就行：
> **① 挑好 `UPM=1000` 全字库源字体 → ② `ifont.sign.lc` 转 `PingFangUI.ttc` → ③ 跑 `scripts/patch_cff_punct.py`（用 `mid` 档） → ④ 跑 `scripts/otf_subset_to_ttf.swift` 出 `SFUI.ttf` → ⑤ 跑 `scripts/patch_adtnumeric.py` 出 `ADTNumeric.ttc` → ⑥ 跑 `scripts/patch_statusbar_battery.py` 出 `SFProRoundedStatusBar.ttf` → ⑦ 在 Lara「自定义覆盖」填入四个对应路径依次导入并注销。**
