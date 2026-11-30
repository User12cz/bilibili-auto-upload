# 更换已发布稿件封面（全量补换）

面向「已经发出去的稿件，封面要用本地指定图片」的场景。**已发布稿件必须走编辑页单独换**，与投稿时设封面是两件事。2026-11-11 起 `scripts/upload.js` 已在投稿时直接改主封面并做 hash 回读（见 `selectors.md`「封面」节）；本文的批量补换闭环作为全量兜底验收仍然必须执行。

改 `scripts/fix-cover.js` 前先读本文；投稿页选择器另见 `selectors.md`。

---

## 1. 先判定是不是「假成功」

历史根因（真机探测确认，2026-11-11 已修复）：旧 `uploadCover()` 点 `.cover-empty`「添加封面」上传本地图，B 站把它加成**第二张候选封面**，主封面槽 `.cover-module-main .cover-img` 仍是视频抽帧的 `data:image/jpeg;base64,...`；同时 `return true` 只表示「封面弹窗不再打开」，不校验平台保存的是哪张图。所以日志每条都写「封面已设置」，平台上却是智能封面／抽帧，还顺带开启多封面定向分发（`is_ab_cover=1`）。

现实现（投稿时）：点主封面「封面设置」→ `setInputFiles(本地 png)` → 点「完成」/「确认同步」→ 监听 `x/vu/web/cover/up` 返回的 URL → 回读主封面 `background-image` 的 32 位 hex 必须命中该 URL，失败即中止投稿；提交后再查新稿 `Archive.cover`。详见 `selectors.md`「封面」节。**但对平台上已有的稿件，判定与补换仍只看平台证据。**

**唯一可信的是平台证据**，不要看脚本日志：

| 取数方式 | 字段 | 备注 |
|---|---|---|
| `GET member.bilibili.com/x/web/archives?status=...&pn=N` | `arc_audits[i].Archive.cover` | 列表接口，适合批量核验 |
| `GET member.bilibili.com/x/vupre/web/archive/view?topic_grey=1&bvid=<BV>` | `data.archive.cover` / `cover43` | 单条详情；`data` 是**嵌套结构**，不在顶层 |

`is_ab_cover=1` 表示账号开着 AB／智能封面实验；`ab_cover_info.ab_covers` 是候选封面。平台自动封面常是视频里的帧，底部带成片自带的蓝色信息条；本地 png 通常是干净截帧，肉眼也能区分。

**图像比对判据**（Python + Pillow，可选但最强）：把平台封面与本地 png 各 resize 到 64×64，算 RGB 三通道平均绝对差；`< 12` 视为同一张图（实测真换成功为 0.01–0.5，智能封面为 15–170）。再配 dHash 距离 `< 40` 可排除巧合。

```python
from PIL import Image, ImageChops, ImageStat
a = Image.open(platform_img).convert('RGB').resize((64, 64))
b = Image.open(local_png).convert('RGB').resize((64, 64))
mad = sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3.0
```

---

## 2. 编辑页的三种封面状态

统一入口：`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=<BV>`

进页面先等 `.cover-module-main .cover-img` 挂载（SPA 未渲染完就操作会连锁失败），再按状态分流：

| 状态 | 识别特征 | 前置动作 |
|---|---|---|
| **普通**（`is_ab_cover=0`） | 点 `.cover-module-main .cover-img` 直接弹出「封面制作」 | 无，直接进第 3 节 |
| **封面定向分发**（`is_ab_cover=1`） | 有「封面矩阵 / 封面定向分发中」；点主封面弹「终止封面定向分发进程」 | 点「**确定推全**」→ 主封面显示「已下线」→ hover `.cover-module-pk .cover-img` → 点 hover 后才出现的隐藏 `span.edit-text`「封面设置」→ 弹窗点「确定」→ 出现「封面制作」 |
| **封面 PK 测试中** | 主封面显示「播放贡献 xx%」、PK封面区有「**终止测试**」、提示「封面测试中，暂不支持编辑封面」、`.cover-slot` 带 `cover-slot-disabled` | 点「终止测试」→ 弹「终止封面测试进程」（可选「最佳」封面）→ 点「**确定推全**」→ 显示「测试终止，已应用您选择的封面」→ 再点一次主封面 → 出现「封面制作」 |

**易错点**

- 按钮文本是「**确定推全**」，不是「确认推全」。`getByText('确定', {exact:true})` 匹配不到它，必须精确写「确定推全」。
- 「封面设置」是隐藏元素，只有 **hover** `.cover-module-pk .cover-img` 后才出现；直接点封面矩阵图只会再次弹出「终止封面定向分发进程」，这正是「找不到图片上传控件」的常见原因。
- 三种状态最终都汇合到同一个「封面制作」弹窗，后续流程完全一致。
- 提交按钮是 `span.submit-add` / `div.submit-add`，**不是 `<button>`**；`evaluate` 内 `el.click()` 不触发 Vue handler，必须 Playwright 原生 `locator.click({force:true})`。

---

## 3. 统一换封面流程

1. 在「封面制作」弹窗里找图片 input。页面上同时存在 mp4、`.txt`、image 三种 `input[type=file]`，**必须按 `accept` 过滤**：
   ```js
   const idx = [...document.querySelectorAll('input[type=file]')]
     .findIndex((e) => /image/i.test(e.getAttribute('accept') || ''));
   ```
2. `setInputFiles(本地 png)`。
3. 点「完成」。这一步才真正触发上传：B 站会连续发两次
   `POST member.bilibili.com/x/vu/web/cover/up`（multipart `cover=data:image/jpeg;base64,...`），分别生成 4:3 与 16:9 两版，各返回 `data.url`。
4. 点 `.submit-add`「立即投稿」→ 等页面出现「稿件投递成功」。
   底层是 `POST member.bilibili.com/x/vu/web/edit`，body 带 `cover`(16:9)、`cover43`(4:3)、`ai_cover:0`、`is_ab_cover:0`、`ab_cover_info:null`。
5. **平台核验**：取 `data.archive.cover`，抽出 URL 里的 32 位 hash，必须命中本次 `cover/up` 返回的某个 URL。命中才算成功。

**铁律**：点了提交不算成功，toast「稿件投递成功」也不算最终证据，只有平台 `cover` 命中才算。每条都核验，不要等跑完再抽查。

---

## 4. 构建目标清单（`--build`）

1. **本地封面索引**：递归扫素材根目录（含各批次子目录）下的 `*.png/*.jpg`，文件名先去掉 `.00_xx_xx_xx.StillNNN` 之类时间戳后缀，再归一化。
2. **平台稿件列表**：`GET member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=N&ps=100&coop=1&interactive=1[&keyword=...]`。
   - **`ps` 会被忽略，每页固定返回 10 条**，必须按 `data.page.count` 分页到底。
   - 用 `keyword=<业务关键词>` 可一次覆盖全平台并大幅减少页数；不加 keyword 就只能靠分页扫全量。
   - 全量确认是否漏目标时，务必用 keyword 搜索，**不要只扫前 100 页**。
3. **归一化匹配**（与 `lib/items.js` 的 `norm()` 保持一致）：
   ```js
   const norm = (s) => String(s || '')
     .replace(/[®™©]/g, '')
     .replace(/\s+/g, '')
     .replace(/[：:·・\-—_]/g, '')
     .toLowerCase()
     .replace(/^sandvikcoromant/, ''); // 换成实际品牌前缀
   ```
4. 输出 `data/cover-targets.json`，每条含 `{bvid, aid, title, ab, cover, local, dir}`。
5. **改名版**：若平台标题与封面文件名只是措辞不同（如「防脱安全装置」vs「防拉脱装置」），归一化匹配不上。用「同一批次相邻稿件 + 剩余未使用封面数 = 未匹配稿件数」交叉验证后，人工确认补入清单，并在报告里标注为改名版，便于复核／回退。
6. 素材目录里确实没有对应封面的稿件、以及尚未发布的视频，都不在可换范围，要在结论里明确列出，不要擅自拿近似图凑数。

---

## 5. 限流（大批量必读）

连续约 100 次编辑后，`archive/view` 会返回：

```json
{"code":-702,"message":"请求频率过高，请稍后再试","ttl":1}
```

**症状很有迷惑性**：编辑页 HTTP 200、标题正常、`x/web/archives` 仍 `code:0`（登录态没问题），但稿件详情拿不到 → 表单全空（标题 0/80）、`.cover-module-main .cover-img` 根本不渲染 → 脚本报 `locator.waitFor: Timeout 25000ms exceeded`，且此后**每一条都连续失败**。

处理：

- **不要盲目重试**，连续空跑只会加重限流。先停任务，用轻量探针查 `archive/view` 的 `code`。
- 实测冷却约 20–30 分钟；脚本用 `--wait-rate` 在启动前自动等待，`--rate-guard` 在失败时检测并暂停等待，间隔 ≥90 秒。
- 恢复后降速：每条间隔 15 秒、每 10 条休息 2 分钟。
- **核验阶段改用 `x/web/archives` 列表接口取 `cover`**（不受 `archive/view` 限流影响），不要逐条打 `archive/view`，否则刚解除的限流会立刻复发。
- 断点状态逐条落盘，限流中断后直接重跑即可续上，已完成条目不会重复提交。

---

## 6. 脚本用法

```bash
# 1) 建目标清单（keyword 按实际业务改）
node scripts/fix-cover.js --account account2 --build --covers "F:/素材根目录" --keyword "业务关键词"

# 2) 先看清单，确认条数与范围
#    data/cover-targets.json

# 3) 演练一条（停在上传前，不改动平台）
node scripts/fix-cover.js --account account2 --bvid BV1xxxxxxxx --dry

# 4) 正式批量（含限流治理）
node scripts/fix-cover.js --account account2 --gap 15000 \
  --wait-rate --rate-guard --batch-size 10 --batch-rest 120000

# 5) 只重试失败项
node scripts/fix-cover.js --account account2 --retry-failed --rate-guard

# 6) 全量核验（列表接口取当前 cover，与本次上传 URL 比对）
node scripts/fix-cover.js --account account2 --verify --keyword "业务关键词"
```

参数：`--targets <file>` / `--state <file>` 可换路径；`--limit N`、`--bvid <BV>`、`--dry`、`--check-every <ms>`、`--max-wait <分钟>` 用于调试与限速。

状态落在 `data/cover-fix-state.json`（`done` / `failed`，逐条保存）；日志写在账号 `logDir` 下的 `cover-fix.log`；核验报告写 `data/cover-verify-report.json`。

---

## 7. 症状对照表

| 现象 | 真实原因 |
|---|---|
| 日志「封面已设置」但平台是视频抽帧 | 旧 `uploadCover()` 点了「添加封面」只加成第二张候选，且只判弹窗关闭；现已改主封面 + hash 回读 |
| 找不到 `input[accept*=image]` | 只点了封面矩阵图，没点 hover 后的「封面设置」并确认弹窗；或页面处于「封面 PK 测试中」未终止 |
| 投稿时报「封面弹窗未打开（主封面区尚未可交互）」 | 填完表单后页面滚到下方或有浮层接住坐标点击；`openCoverDialog()` 已加 `scrollIntoViewIfNeeded` + DOM click 兜底 + `Escape` 关浮层重试，诊断看日志 `[封面诊断]`（详见 `selectors.md`「封面」节）。`--dry` 可能不复现，必须看真实投稿结果 |
| 一直弹「终止封面定向分发进程」 | 在用普通 AB 流程处理，却反复点封面矩阵图而非「封面设置」 |
| 「确定推全」点不到 | 按钮文本是「确定推全」不是「确认推全」；或当前状态是「终止测试」 |
| 从某条起连续 `locator.waitFor Timeout` | `archive/view` 触发 `-702` 限流，不是登录态掉了 |
| 提交后 `cover` 没变 | 只点了「立即投稿」没等平台落库；或点「完成」后裁剪未渲染完就提交 |
| 早期稿件漏换 | 只扫了稿件列表前几页；用 `keyword` 搜索覆盖全平台 |

---

## 8. 实战校验结果（2026-11-09）

一次全量补换：平台数百条稿件，按业务关键词命中百余条，能精确匹配本地封面的全部换成指定 png。过程中触发过一次 `-702` 限流、遇到 2 条「封面 PK 测试中」状态。最终重新从平台下载当前封面与本地 png 逐张比对，像素差 0.01–0.48（平均 0.25），**全部判为同一张图，0 条不一致**。

结论：只要守住「三种状态分流 + 逐条平台 hash 核验 + 限流降速 + 最终图像比对」这四条，批量换封面可以做到零漏换、零误判。

---

## 9. 新投稿强制使用本地封面（长期规则）

> **用户长期要求：以后每次上传都必须用素材目录里提供的对应封面**，不允许 B 站默认帧、智能封面、AB 封面实验或视频抽帧。

现在 `upload.js` 已在投稿时直接改主封面、监听 `cover/up`、回读主封面 hash，并在失败时中止投稿（第 1 节）。但**封面铁律仍要求两段都必做**：投稿前检查封面齐全，投稿后跑全量闭环做平台侧兜底验收——投稿时的 hash 回读是页面证据，平台 `Archive.cover` 才是最终判据；`data/cover-needs-fix.json` 里若出现记录，必须补换。

### 9.1 投稿前：封面必填

```bash
node scripts/fix-cover.js --account account2 --check-missing --covers "F:/素材根目录"
```

- 只对各批次目录里的**成片 mp4** 逐个查同名 png；`原视频` / `raw` / `source` 这类二级原始素材目录不参与检查，避免把原始素材误判成待投稿件。
- 文件名走与 `lib/items.js` 一致的归一化（`®™©`、空格、`：:·・-—_`、品牌前缀），不要求字符级完全相同。
- 有缺封面条目 → 输出 `data/missing-covers.json`、退出码 2。**先补齐 png 再投稿**，不要让它退化成默认帧。
- 简介 txt 可以缺，封面不可以缺。

实战例：某批 16 个成片 mp4 只有 15 张 png，检查准确报出 `切屑形成工艺解析.mp4` 缺封面——这正是平台上「切屑成形工艺解析」没有对应封面可换的原因。

### 9.2 投稿后：核验 + 补换闭环

```bash
node scripts/upload.js --account account2 --limit <总数> --force
node scripts/fix-cover.js --account account2 --build --covers "F:/素材根目录" --keyword "业务关键词"
node scripts/fix-cover.js --account account2 --gap 15000 --wait-rate --rate-guard
node scripts/fix-cover.js --account account2 --verify --keyword "业务关键词"
```

- `--build` 每次重建**最新全量**目标清单，把刚投稿的新稿件纳入。
- `--state`（默认 `data/cover-fix-state.json`）必须复用同一个：已在 `done` 里的老稿件自动跳过，只处理新投稿，既不会重复提交，也不会把已换好的封面再换一遍。
- 补换阶段会触发 `-702` 限流，所以 `--wait-rate` / `--rate-guard` 必带；核验改用列表接口，别逐条打 `archive/view`。
- 验收：`--verify` 全部 `status=ok`；需要最强证据时再按第 1 节做 64×64 像素比对。任一条不达标必须补换到达标。

### 9.3 无人值守注意

`run-daily.bat` 只跑上传，不会自动执行封面闭环。若走计划任务，需把 9.2 的第 2、3 步串进同一批处理（或在每次任务后由会话补跑）：投稿时虽已改主封面并回读 hash，但仍缺全量平台证据验收，且 `data/cover-needs-fix.json` 里若有记录必须补换。核对时要确认批处理里确有这两步，而不是只看上传日志。

### 9.4 检查清单

- [ ] `--check-missing` 退出码 0（无缺封面条目）
- [ ] 投稿日志出现「封面已核验（主封面 hash 命中本地上传）」，提交后「平台证据：新稿封面命中本次上传的本地封面」
- [ ] `data/cover-needs-fix.json` 无新增待补换记录
- [ ] 投稿后跑了 `--build` + 批量补换 + `--verify`
- [ ] 所有新稿 `status=ok` / 像素差 < 12
- [ ] 平台 `is_ab_cover=0`（AB 实验已关闭）
