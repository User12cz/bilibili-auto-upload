---
name: bilibili-auto-upload
description: 将本地视频批量自动投稿到 B 站创作中心（标题、简介、创作声明、标签、封面、分区、定时/立即发布），支持对已发布稿件「更换视频」（只换 mp4、保留 BV 号/播放量/评论/合集归属），以及「更换已发布稿件封面」（把智能封面/视频抽帧批量换成指定 png，覆盖普通/封面定向分发/封面 PK 测试中三种状态，含 -702 限流治理与平台证据核验）；附登录态持久化、按标题查重、每日一次守卫、失败可续跑、Windows 计划任务与多账号隔离。当出现「自动上传 B 站」「B 站投稿自动化」「批量传视频到哔哩哔哩」「定时发布到 B 站」「B 站换视频」「更换已发布视频」「B 站换封面」「更换封面」「封面不是我想要的」等需求时使用；不触发：单条视频查数据/看播放量、改稿件标题分区标签、抖音或小红书等其它平台投稿、纯写标题简介文案——这些不在本技能范围。
description_zh: 将本地视频批量自动投稿到 B 站创作中心（标题、简介、标签、封面、分区、定时/立即发布），并可对已发布稿件批量「更换视频」（保留 BV 号/播放量/评论）与「更换封面」（把智能封面/抽帧换成指定 png，含限流治理与平台证据核验）；附登录态持久化、按标题查重、失败续跑、多账号隔离。适用于 B 站投稿自动化、批量换视频、批量换封面等需求。
description_en: Batch-upload local videos to Bilibili Creator Center (title, description, tags, cover, category, timed or immediate publishing), and replace the video file or the cover of already-published archives while keeping BV number, views and comments. Use it for Bilibili upload automation, batch video replacement and batch cover replacement.
version: 1.0.0
author: Lin
metadata:
  agent_created: true
---

# B 站视频上传与重传（更换视频）

## 用途

把一批本地视频按既定稿件信息自动投到 B 站，省掉逐条手工填表。还支持**对已发布稿件「更换视频」**——只替换 mp4 文件，保留 BV 号、播放量、评论与合集归属（详见下方专章）；以及**对已发布稿件「更换封面」**——把 B 站智能封面/视频抽帧批量换成素材目录里指定的 png（详见下方专章与 `references/cover-replacement.md`）。定位是「半无人值守」：常规流程全自动，遇到 B 站风控验证才需要人工介入一次。

## 适用与不适用

适用于：同一批视频、统一分区与固定标签、简介来自同名文本文件、封面来自同名图片的批量投稿场景；以及**已发布稿件换成新视频文件**（更换视频，保 BV/播放量/评论）。

不适用于：需要逐条撰写差异化文案、或要求完全无人干预（B 站滑块/手机验证无法自动通过）的场景；需要多账号**同时并发**操作同一批次的场景（多账号请按账号串行执行，见「多账号」章）；以及需要改动稿件标题/分区/标签本身的修订（本能力的「更换视频」只换文件，不动其他字段）。

## 必须先告知用户的三条硬约束

1. **风控无法绕过**。登录态过期或触发滑块、手机验证时脚本必然卡住，只能人工扫码一次。
2. **定时发布最小粒度是 5 分钟**。需要 1–2 分钟间隔连发时，只能改用「立即投稿」，由脚本按间隔连续提交。
3. **投稿数量受账号等级限制**。单日上限由 B 站决定，脚本超限时该条会失败，属正常现象。

## 封面铁律（每次投稿必须遵守，长期规则）

**用户提供的封面是唯一允许的封面。** 每一条新投稿都必须使用素材目录里与该视频对应的那张 png，**不允许**回退到 B 站默认帧、智能封面、AB 封面实验或视频抽帧。这是长期规则，不因批次、账号或投稿方式改变。

1. **封面必填**：mp4 + 同名 png 缺一不可。缺 png 时不要投这条，先补齐封面再跑；简介 txt 可以缺，封面不可以。
2. **投稿时就改主封面，失败即中止**：`upload.js` 的 `uploadCover()` 必须点主封面的「封面设置」（`.cover-module-main .cover-img` → `span.edit-text`），**不是** `.cover-empty`「添加封面」（后者只加第二张候选，主封面仍是视频抽帧）。上传后监听 `x/vu/web/cover/up` 返回的 URL 并回读主封面 `background-image`，hash 命中才算成功；不命中重试一次，仍失败就中止投稿，绝不退化成默认帧。
3. **不认日志，只认平台**：旧日志「封面已设置」只代表弹窗关闭，不能作数。现在脚本会打「封面已核验（主封面 hash 命中本地上传）」，并在提交成功后查新稿 `Archive.cover` 再核一次；平台真实封面看 `Archive.cover`（`x/web/archives` 列表，或 `x/vupre/web/archive/view` 的 `data.archive.cover`），`is_ab_cover=1` 说明还开着智能封面实验。**投稿后仍要跑封面闭环**（下方三步）做全量兜底验收，不要因为投稿时已核验就跳过整批核验。
4. **验收标准**：平台封面与本地 png 做 64×64 像素比对，平均差 `< 12` 才算同一张；或 `fix-cover.js --verify` 全部 `status=ok`。任一条不达标必须补换到达标。

### 投稿前：封面齐全检查

```bash
node scripts/fix-cover.js --account account2 --check-missing --covers "F:/素材根目录"
```

只检查各批次目录里的成片 mp4 是否都有同名 png（不会把「原视频 / raw / source」等原始素材目录算进来），缺封面清单写 `data/missing-covers.json`，有缺失时退出码为 2。**有缺封面条目就不得投稿**，先补齐 png。

### 每轮投稿后的封面闭环（固定三步）

```bash
# 1) 投稿
node scripts/upload.js --account account2 --limit <总数> --force
# 2) 重建目标清单（keyword 换成实际业务关键词）
node scripts/fix-cover.js --account account2 --build --covers "F:/素材根目录" --keyword "业务关键词"
# 3) 补换 + 核验（state 复用 data/cover-fix-state.json，已换过的自动跳过，只处理新投稿）
node scripts/fix-cover.js --account account2 --gap 15000 --wait-rate --rate-guard
node scripts/fix-cover.js --account account2 --verify --keyword "业务关键词"
```

复用同一个 `--state` 文件是关键：`--build` 每次生成最新全量清单，而 `done` 里的稿件会被跳过，既不会重复提交，也不会把已换好的封面再换一遍。补换阶段可能触发 `-702` 限流，所以 `--wait-rate` / `--rate-guard` 必须带上。

**计划任务场景**：`run-daily.bat` 只跑上传，不会自动执行封面闭环。投稿时虽已改主封面并回读 hash，但无人值守时若未把第 2、3 步串进同一批处理，仍缺全量平台证据验收，且 `data/cover-needs-fix.json` 里的待补换记录没人处理；每次投稿后由会话补跑亦可。

## 首次部署

1. 选定工作目录（建议独立空目录，勿放系统盘根目录）。
2. 复制 `assets/project-template/` 全部内容到该目录，得到 `scripts/`、`lib/`、`config.json`、`run-*.bat`；`batch/` 为**作者本机自用**的编排脚本（内含本机素材目录与人名清单），使用前须按其头部注释与同目录下 README 改成本机路径；不配置则跳过本章，**不影响** `upload.js` / `fix-cover.js` / `replace-video.js` 三条主链路。
3. 安装依赖：
   ```bash
   npm install
   npx playwright install chromium
   ```
   **系统要求：仅 Windows 10+**（`.bat` 启动脚本、计划任务、`chcp`、`tasklist`、`%LOCALAPPDATA%` 均为 Windows 专有）。
   三条主链路是**纯 Node 实现**，上面两条装完即可用；只有 `batch/` 需要额外 Python：
   ```bash
   pip install -r requirements.txt
   ```
   `requirements.txt` 里是 `Pillow`（封面像素比对 MAD<12 的执行依赖）与 `openpyxl`（Excel 台账）。
   `pip install -r requirements.txt` 这一条**只在你要跑 `batch/` 时才需要**；不装的话 `batch/verify.py` 与 `batch/make.py` 会 `ImportError`。
   可选：`ffmpeg`/`ffprobe`（仅 4K 自动识别，缺了只跳过【4K】前缀不报错；可在 `config.json` 的 `ffprobePath` 指定绝对路径，缺省走 PATH）。
4. 按下方「配置项」修改 `config.json`，重点是 `sourceDir`（素材目录）、`category`（分区）、`defaultTags`。`sourceDir` 保持占位符 `<...>` 不改时，脚本会在开始干活前直接报错退出，不会静默跑错目录。
5. 扫码登录一次，凭据落在本地 `browser-profile/`，后续复用：
   ```bash
   node scripts/login.js
   ```
6. 确认账号在线：
   ```bash
   node scripts/status.js
   ```
7. 演练一条，只上传填表但不提交：
   ```bash
   node scripts/upload.js --dry --limit 1
   ```
   检查 `logs/debug/` 下最新截图，核对标题、简介、标签、封面、分区无误后再进入下一步。
8. 注册计划任务（Windows，PowerShell）：
   ```powershell
   $dir = "<工作目录绝对路径>"
   $act = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$dir\run-daily.bat`"" -WorkingDirectory $dir
   $trg = New-ScheduledTaskTrigger -Daily -At 18:30
   $set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
   Register-ScheduledTask -TaskName "BiliUploader_Daily" -Action $act -Trigger $trg -Settings $set -Force

   $act2 = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$dir\run-catchup.bat`"" -WorkingDirectory $dir
   $trg2 = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
   Register-ScheduledTask -TaskName "BiliUploader_CatchUp" -Action $act2 -Trigger $trg2 -Settings $set -Force
   ```
   `-AtLogOn` 那条负责关机漏跑后的补投，靠脚本内的「当天只跑一次」守卫避免重复。

## 素材约定

同目录下同名三件套。**简介可缺，封面必填**——缺 png 的条目不得投稿，先补齐封面再跑（见「封面铁律」）：

| 文件 | 作用 |
|---|---|
| `名称.mp4` | 视频本体，与文案、封面同名 |
| `名称.txt` | 简介正文，脚本会在其后自动拼接 `descFooter` |
| `名称.00_xx_xx_xx.StillNNN.png` | 封面，取同名匹配，`00_…` 之后的后缀会被忽略 |

命名差异（多余空格、`®`、`™`、`-`）由 `lib/items.js` 的归一化函数自动对齐，无需手工改名。

## 配置项

| 键 | 说明 |
|---|---|
| `sourceDir` | 素材目录（单批次，当前要投的那一个目录） |
| `sourceRoot` | 批量素材根目录，按人名/批次建立一级子目录；仅 `batch/` 编排脚本使用，主链路不读 |
| `batchPeople` | 人名清单数组，与 `sourceRoot` 下的一级子目录名一致；`batch/` 脚本据此逐个扫描，留空则 `batch/` 脚本直接报错退出 |
| `dailyLimit` | 单次运行最多投几条；设很大即「当天清空」 |
| `publishMode` | `timed` 定时发布 / `immediate` 立即投稿 |
| `publishTime` | `timed` 模式的目标时间，`HH:MM`，仅支持 5 分钟整数倍 |
| `staggerMinutes` | `timed` 模式下多条之间的错峰分钟数 |
| `gapSeconds` | `immediate` 模式下两条提交的间隔秒数 |
| `category` | `{main, sub}`，如 `{科技, 数码}`，写入后显示为「科技数码」 |
| `defaultTags` | 固定标签，追加在自动标签之后 |
| `tagMax` | 标签上限，B 站上限 10 |
| `creationStatement` | 创作声明，通常填「内容无需标注」 |
| `collection` | 投稿时加入的视频合集名称，如「刀具」；留空则不加入。合集需已在该账号存在 |
| `descFooter` | 追加在每条简介末尾的固定文案 |
| `tagBlacklist` | 需要剔除的标签词，防 B 站推荐词混入 |
| `headless` | 保持 `false`，无头浏览器触发风控概率显著升高 |

单条视频的专属标签写在 `data/tags.json`，键为视频文件名（与 `mp4` 同名，匹配走 `lib/items.js` 的归一化，不必精确对齐 `®™©` 与空格）；值为该视频的专属标签数组，最多 4 个，运行时再追加 `defaultTags`。未配置时由 `lib/autotag.js` 按标题与简介关键词自动生成。格式与示例见 `assets/project-template/data/tags.example.json`（把该文件复制为 `data/tags.json` 后按需增删即可，缺这个文件也能跑，只是少了专属标签）。

## 多账号

一套代码跑多个 B 站账号，靠**账号名**隔离全部状态，互不干扰。

- 账号配置放在 `accounts/<名称>.json`，只需写与 `config.json` 不同的键；未写的键继承 `config.json`
- 每个账号默认自动隔离三样东西：`profileDir`（浏览器配置）、`stateFile`（已投记录）、`logDir`（日志）
- 所有脚本都接受 `--account <名称>`；不传则用 `config.json` 的默认账号

```bash
node scripts/login.js   --account account2   # 该账号扫码登录
node scripts/status.js  --account account2   # 确认是哪个账号在线
node scripts/upload.js  --account account2   # 用该账号投稿
```

计划任务的批处理默认读取 `data/current-account.txt` 第一行作为账号，文件缺失时回退默认账号，并自动追加 `--account <账号>`。切换每日任务账号只需改这个文件，无需重注册任务；仍可手动 `run-daily.bat --account <账号>` 覆盖。

**`--limit` 与查重的顺序陷阱**：脚本先按 `--limit` 截断队列、再拿账号已有稿件查重。已存在的条目不会被计入 `--limit`，所以「补传剩余」时要把 `--limit` 设成 **≥ 该目录视频总数**（例如 20），否则只会取到已存在的前 N 条、查重后一条都不传。同理，`--limit 10` 不等于「传 10 条新的」。

### 已知限制（查重与投稿成功判定，知情使用）

以下两条限制**代码未改**，使用前必须知道，必要时人工兜底：

1. **查重只覆盖最新一页**：`upload.js` 的 `existingTitles()` 只取 `x/web/archives?...&pn=1&ps=50` 一页，而平台忽略 `ps`、每页固定 10 条（见 `references/cover-replacement.md` 第 4 节），因此查重实际只比对**最近 10 条**标题。素材量大于 10 条时，更早发布过的同名稿件**不会被查重命中**。兜底做法：投稿前用 `node scripts/archives.js --account 名称` 人工核对线上标题，或按 `references/cover-replacement.md` 的 `keyword` 查询确认目标标题不存在再跑。
2. **投稿成功判定可能误判**：`upload.js` 提交后靠页面 toast 文本（「投稿成功/稿件投递成功/提交成功」）或 **URL 离开投稿页** 判定成功，URL 这条兜底不等于稿件已生成（历史上出现过「点了提交、页面跳走、稿件并未创建」）。因此 toast 缺失、仅 URL 变化时，**必须**用 `archives.js` 或创作中心列表复核该稿件真实存在，不要仅凭日志认为成功；`batch/run.js` 另有「未捕捉到明确的成功提示」判失败的保护，跑 `upload.js` 时没有这层保护。

两个账号同时挂计划任务时，**启动时间必须错开至少 30 分钟**：同机并发跑两个 Chromium 实例会争抢 CPU 与网络，且同 IP 短时间大量投稿更容易触发风控。

### 复用浏览器里已有的登录态

若某个账号已经在 Edge 里登录过，可以导出其 Cookie 而不必重新扫码：

```bash
node scripts/import-edge.js --account account2 --check    # 只检查，不启动浏览器
node scripts/import-edge.js --account account2            # 正式导出
```

`--check` 会报告 Edge 是否安装、用户数据目录是否存在、Edge 进程是否在运行，不写任何文件。

正式导出前**必须完全退出 Edge**（任务管理器结束全部 `msedge.exe`），否则 Chromium 的 profile 独占锁会导致启动失败。导出结果是 `accounts/account2/edge-storage.json`，在账号配置里加一行启用：

```json
"storageState": "./accounts/account2/edge-storage.json"
```

之后上传仍跑在独立 profile 上，Edge 可照常使用——只借用一次 Cookie，不长期占用。

**不要让上传任务直接跑在 Edge 的真实配置目录上。** 用 `browser.userDataDir` 指向 Edge 目录虽然能省掉导出步骤，但 Edge 一打开就锁住该目录，18:30 的任务必然启动失败。

### 非标准 Chromium 浏览器

Playwright 官方只支持 `chrome`、`msedge`、`firefox`、`webkit` 四种通道。国产 Chromium 内核浏览器（星愿、360、QQ 等）可用 `browser.executablePath` 指向其 exe 尝试，但不保证 Cookie 加密方式与协议版本兼容，失败时回退到扫码登录。

## 常用命令

```bash
node scripts/login.js                          # 扫码登录（凭据持久化）
node scripts/status.js                         # 查看登录账号与等级
node scripts/archives.js                       # 列出账号现有稿件及定时时间
node scripts/upload.js                         # 按配置跑一轮
node scripts/upload.js --dry --limit 1         # 演练，不提交
node scripts/upload.js --limit 3 --force       # 指定数量并忽略「当天只跑一次」
node scripts/upload.js --file 关键词           # 只处理文件名含关键词的条目
node scripts/delete.js --account 名称 --keyword 关键词   # 删已发布稿件（重传前置，会丢 BV/播放量/评论，慎用）
node scripts/import-edge.js --account 名称     # 从 Edge 导出该账号登录态
node scripts/fix-tags.js --account 名称        # 清理已发布稿件上的残缺标签（见下）
node scripts/scrape-collection.js --account 名称   # 抓合集全部单集(序号+BV)→ data/collection-*.json
node scripts/replace-video.js --account 名称 --limit 50   # 批量「更换视频」(按序号匹配本地mp4)
node scripts/replace-video.js --seq 0001        # 只换单条（测试）
node scripts/replace-video.js --seq 0001 --dry-run   # 只上传不保存（安全验证）
node scripts/fix-cover.js --account 名称 --check-missing --covers "素材根目录"   # 投稿前检查每条视频都有封面（封面铁律）
node scripts/fix-cover.js --account 名称 --build --covers "素材根目录" --keyword "关键词"  # 建封面目标清单
node scripts/fix-cover.js --account 名称 --bvid BV1xxxxxxxx --dry   # 演练单条换封面（不提交）
node scripts/fix-cover.js --account 名称 --wait-rate --rate-guard    # 批量换封面（含限流治理）
node scripts/fix-cover.js --account 名称 --verify --keyword "关键词" # 全量核验平台封面
node <任意脚本>.js --account 名称              # 指定账号运行
```

运行日志写入 `logs/YYYY-MM-DD.log`，失败现场截图与 HTML 落在 `logs/debug/`。

## 执行流程

每条视频按以下顺序操作，任何一步失败都记录日志并尽量继续：

1. 打开投稿页，确认登录态有效
2. 投递视频文件，等表单可用（B 站允许不等转码完成就投稿）
3. 填标题（默认取文件名，去扩展名）
4. 填简介（`txt` 正文 + `descFooter`）
5. 选创作声明
6. **删除 B 站预填的推荐标签**，再写入自动标签 + 固定标签，写完回读核对
7. 点主封面的「封面设置」上传**用户提供的** png → 点「完成」/「确认同步」→ 监听 `cover/up` URL 并回读主封面 hash；日志须出现「封面已核验（主封面 hash 命中本地上传）」，否则脚本中止投稿。提交后再查新稿 `Archive.cover`，投稿后仍按「封面铁律」跑全量闭环兜底验收
8. 选分区并回读校验；配置了 `collection` 时再选合集并回读（合集只选不建，需账号已存在该合集）
9. 按 `publishMode` 定时发布或直接投稿
10. 校验投稿结果，成功后写入 `data/state.json`

开跑前先拉取账号已有稿件标题做查重，已存在同名稿件直接标记跳过，避免重复投稿。

## 更换视频（修改已发布稿件，保留 BV/播放量/评论）

**场景**：已发布的稿件要换成新 mp4 文件，但**保留 BV 号、播放量、评论、合集归属**。绝不要删了重传（会丢一切），用创作者中心的「更换视频」。

**前置**：账号已有稿件在合集里；本地新文件按「文件名开头序号」与线上单集对应（本地 `0001 链传动1C.mp4` ↔ 合集单集标题 `0001 链传动1C`，其余文字可不同）。

编辑页 / 合集页的 DOM 细节（选择器、确认弹窗、成功标志）见 `references/selectors.md` 的「编辑页（更换视频）」节——改 `replace-video.js` 前先读。

### 步骤

1. **抓合集映射**（只需一次，合集结构不变则复用）：
   ```bash
   node scripts/scrape-collection.js --account account2
   ```
   - 进创作者中心「合集管理」→ 点目标合集卡片（合集名见 `config.json` 的 `seasonName`）的「编辑」→ 编辑合集页。
   - 单集行是 `div.ep-table-tr`；稿件 BV 在 `a.ep-section-edit-video-list-item-archive-title` 的 href（`//www.bilibili.com/video/BV...`）；序号取 `.title-text-content` 开头数字。
   - 输出 `data/collection-<seasonId>.json` + `.csv`（序号+标题+BV）。数百条一页全加载，无需翻页。

2. **批量换片**：
   ```bash
   node scripts/replace-video.js --account account2 --limit 50
   ```
   - 读 collection 映射，按序号与本地 `sourceDir` 的 mp4 **交集**匹配（数百个本地文件 ↔ 数百条单集可替换；合集里无本地文件的单集自动跳过）。
   - 逐条：打开 `member.bilibili.com/platform/upload/video/frame?type=edit&bvid=XXX` → 点「更换视频」(`div.file-item-content-operate`) → 对**可见**的 video `<input type=file accept=".mp4">` 执行 `setInputFiles` → 等「上传完成」→ **真实点击「立即投稿」**(`div.submit-add`) → 处理「确定/确认」弹窗 → 成功标志「稿件投递成功」。
   - 断点续跑：`data/replace-state.json` 记 `done/failed`，默认跳过 `done`；`--force` 重跑全部，`--seq 0001` 单条，`--dry-run` 只上传不保存。
   - 单条间 sleep 20s 限速；条目失败自动重试 1 次（重载页面）。

### 关键坑位（更换视频专属）

- **提交按钮叫「立即投稿」，不是「保存」**，且是 `<div class="submit-add">` 而非 `<button>`。**必须用 Playwright 真实点击** `page.locator('text=立即投稿').last().click({force:true})`；在 `evaluate` 里 `element.click()` 不触发 Vue 提交 handler，会静默无效（页面停在编辑态、无成功提示）。
- 进编辑页后先 `waitForFunction` 等 video file input 出现再操作，否则偶发「未找到视频 file input」（上传器 SPA 未挂载完）。
- 上传后状态恒为「上传完成」，**没有「转码完成」提示**，无需等转码即可点「立即投稿」（转码在投稿后服务端进行）。
- 匹配键是**序号数字**，文件名其余文字可与线上标题不同（如本地 `0001 链传动1C.mp4` ↔ 线上 `0001 链传动1C`）。
- 换片会触发「更换视频后…推荐数据积分将三日生效」提示，属正常，点「确定/确认」继续即可；BV/播放量/评论均保留，仅换文件。

### 另一种重传方式（仅在确需彻底重投时用）

`scripts/delete.js` 可删除已发布稿件、再用 `upload.js` 重传。该方式**会丢失 BV 号、播放量、评论与合集归属**，因此**优先级低于「更换视频」**——只有当你需要改标题/分区，或「更换视频」无法满足时才用。

```bash
node scripts/delete.js --account account2 --keyword 关键词   # 演练：只列将删稿件+BV，不删
node scripts/delete.js --account account2 --confirm --keyword 关键词  # 真删（务必先 archives.js 核对清单）
node scripts/upload.js   --account account2 --limit <总数>    # 删后重传
```

`delete.js` 默认演练；`--confirm` 才真删；支持 `--all` / `--keyword` / `--bvid` 限定范围，`--clear-state` 顺手清 `state.done` 同标题记录。删除走 B 站 API（`member.bilibili.com/x/web/archive/delete`，csrf 取自 cookie `bili_jct`）。**铁律：删除前必须用 `archives.js` 核对清单，绝不用 `--all` 或粗粒度 `--keyword` 裸删。**

## 更换已发布稿件封面（把智能封面换成指定 png）

**场景**：历史批次里投稿日志写了「封面已设置」，平台上却仍是 B 站智能封面／视频抽帧；或用户后来准备了对应 png，要把已发布稿件全部换成指定封面。**已发布稿件必须走编辑页单独换，与投稿时设封面是两件事。**

**历史根因（已在 2026-11-11 修复 `upload.js`）**：旧 `uploadCover()` 点的是 `.cover-empty`「添加封面」，只把用户图加成第二张候选封面，主封面仍是视频抽帧，所以提交后平台保存的是智能封面。现在投稿时直接改主封面并做 hash 回读，详见 `references/selectors.md`「封面」节。

**铁律**：判定一律以平台 `Archive.cover` 为准（`x/web/archives` 列表，或 `x/vupre/web/archive/view` 的 `data.archive.cover`）；最强证据是下载平台封面与本地 png 做 64×64 像素比对，差 `< 12` 才是同一张图。

统一入口 `platform/upload/video/frame?type=edit&bvid=<BV>`，**三种状态必须分流**，否则会卡在「找不到图片上传控件」：

| 状态 | 识别 | 前置动作 |
|---|---|---|
| 普通 `is_ab_cover=0` | 点 `.cover-module-main .cover-img` 直接出「封面制作」 | 无 |
| 封面定向分发 `is_ab_cover=1` | 弹「终止封面定向分发进程」 | 「**确定推全**」→ 主封面「已下线」→ hover `.cover-module-pk .cover-img` → 点 hover 后才出现的隐藏 `span.edit-text`「封面设置」→「确定」 |
| 封面 PK 测试中 | 主封面显示「播放贡献 xx%」、PK区有「终止测试」、提示「封面测试中，暂不支持编辑封面」 | 「终止测试」→ 弹「终止封面测试进程」→「确定推全」→ 再点一次主封面 |

三条路径最后都汇合到「封面制作」弹窗：按 `accept` 找图片 input（页面上同时有 mp4 / `.txt` input）→ `setInputFiles(本地 png)` → 点「完成」（触发 4:3、16:9 两次 `x/vu/web/cover/up`）→ 点 `.submit-add`「立即投稿」→ **用 `archive.cover` 的 hash 命中本次上传 URL 才算成功**。按钮文本是「确定推全」，不是「确认推全」。

**批量必读 `references/cover-replacement.md`**，尤其是 `-702 请求频率过高` 限流：连续约 100 次编辑后 `archive/view` 被限，编辑页 HTTP 200、登录态正常，但表单全空、封面控件不渲染，此后每条都会连续 `locator.waitFor Timeout`。此时不要盲目重试，用 `--wait-rate` 等冷却、`--rate-guard` 中途检测，并降速 15s/条、每 10 条休息 2 分钟；核验阶段改用列表接口取 cover，别逐条打 `archive/view`。

```bash
# 1) 建目标清单（keyword 按实际业务改；改名版需人工确认后补入）
node scripts/fix-cover.js --account account2 --build --covers "F:/素材根目录" --keyword "业务关键词"
# 2) 演练一条，停在上传前
node scripts/fix-cover.js --account account2 --bvid BV1xxxxxxxx --dry
# 3) 批量（状态 data/cover-fix-state.json 逐条落盘，可随时中断续跑）
node scripts/fix-cover.js --account account2 --gap 15000 --wait-rate --rate-guard --batch-size 10 --batch-rest 120000
# 4) 只重试失败项 / 全量核验
node scripts/fix-cover.js --account account2 --retry-failed --rate-guard
node scripts/fix-cover.js --account account2 --verify --keyword "业务关键词"
```

目标清单 `data/cover-targets.json` 由「本地封面索引 × 平台稿件标题归一化匹配」生成。**扫平台要用 `keyword` 覆盖全平台**，别只扫前几页——列表接口的 `ps` 会被忽略、每页固定 10 条。素材目录里确实没有对应封面、或视频尚未发布的，要在结论里明确列出，不要拿近似图凑数。

## 批量编排、台账与像素终检（作者本机自用，不随技能分发为通用能力）

批量日更（如每天几十条）时，不要直接裸跑 `upload.js --limit N`。作者本机沉淀出一套编排 + 台账链路，脚本模板见 `assets/project-template/batch/`；该目录**未通用化**，使用前必读同目录 README 的「已知问题」，不配置也不影响三条主链路：

| 脚本 | 作用 |
|---|---|
| `batch/plan.js` | 按素材根目录枚举候选项，排除 `state.done`、平台已有标题、缺封面、同名重复；探测分辨率生成 `data/4k-titles.json`，再重新构造标题。 |
| `batch/check.js` | 用平台 `x/web/archives` 列表按标题核对本轮哪些已提交，产出 `remaining.json` 待投清单；接口 412 风控时**不覆盖**上一份清单。 |
| `batch/run.js` | 逐条 `upload.js --file <base> --limit 1 --force`；检测「已有任务在运行」「没有待上传的视频」「查重后没有需要上传的稿件」「未捕捉到明确的成功提示」并判失败；连续 3 条失败即停。 |
| `batch/verify-cover.js` + `batch/verify.py` | 抓平台封面做 64×64 像素 MAD 终检，`<12` 视为同一张。 |
| `batch/refresh-platform.js` / `merge-snapshot.js` | 刷新平台快照；合并本轮证据。 |
| `batch/scan.js` + `batch/make.py` | 按人名目录生成 Excel 台账与发布数据报表。 |

**四条必须遵守的口径：**

1. **4K 标题前缀**：`lib/items.js` 的 `buildTitle()` 从 `data/4k-titles.json` 读 norms，命中则在标题前加 `【4K】`。计划脚本写完该文件后**必须调用 `reloadFourK()`** 清掉模块缓存，否则同一进程内标题不带前缀。原片与 `_batch` 成片共用 norm，口径一致。
2. **简介不留空行**：`buildDescription()` 拼接正文与 `descFooter` 后按 `\n` 切分，过滤所有空行再 join（含正文与页脚之间的空行）。
3. **4K 精确匹配**：`upload.js --file <kw>` 实际用 `it.base.includes(kw)` 匹配。带【4K】前缀的标题匹配不到 base，**`--file` 必须传原始 `base`，`expectTitle` 才传带前缀的 `title`**。
4. **封面像素核对的坑**：平台 bvid 大小写敏感，但 Windows 文件名大小写不敏感——仅大小写不同的两个 BV 会共用缓存 jpg 互相覆盖；CDN 偶发 429 会把 HTML 存成 `.jpg`。`verify.py` 对缓存缺失/损坏、或 MAD≥12 的条目，必须按该稿件自身 cover URL **现下载复核**，不可急着重传封面。半透明 png 要先合成黑底再算 MAD，竖版要按 16:9 中心裁剪。

**平台快照只回最新 1000 条**：`batch/refresh-platform.js` 每次直接覆盖会冲掉老稿证据，导致台账把已发布误标为未发布。更新台账前不要用全量抓取覆盖合并快照；应在合并快照基础上增量并入本轮证据（见 `merge-snapshot.js`）。

**台账口径**：状态只认平台线上（`state=0` → 已发布；`state=-40/-30` 且 dtime 在未来 → 定时发布中；其余未发布），不认脚本日志或本机 `state.done`；视频名列「原始文件名」+「平台标题」两列；「存在问题」只标缺封面 png 与封面异常，缺简介 txt、同名改名都不算问题；行按发布/定时时间早→晚排，未发布排最后。

## 已知坑位

投稿页 DOM 结构与陷阱记录在 `references/selectors.md`。改动脚本前必读——其中多数问题无法从界面现象反推，只能靠选择器层面的原因解释。

`references/selectors.md` 含四类内容：通用可见性判定（`position:fixed` 导致 `offsetParent` 恒为 null）、各字段选择器表、封面/分区/定时发布/提交四条链路的正确操作顺序、症状对照表（现象 → 真实原因）。排查时先查症状对照表，再改代码。

## 逻辑层坑位（非选择器）

以下两类坑不在 DOM 层面，改版不会触发，但实战已踩过，务必先读。

### 文件夹改名导致查重失效（高危）

查重有双机制，任一命中即跳过：① `state.json` 的 `done` 按**文件名 base** 过滤；② 开跑前拉取账号已有稿件**标题**比对。两条都依赖「文件名 / 标题稳定不变」。

一旦用户把素材文件夹整体改名，或把单条视频名改动（例如把 `CoroMill 316` 改成 `CoroMill®316`），新文件名既不在 `done`、新标题也不在该账号旧标题集合——任何 `--limit N` 跑法都会把**已发布视频当成新的重复上传**。

防护：

- 改名后，把新文件名手动补进对应账号 `accounts/<名>/state.json` 的 `done`，`reason` 写 `renamed-already-published`，使 `pickQueue` 不再返回它。
- 跑之前先 `node scripts/archives.js --account 名称` 拉线上标题，确认队列里没有已发布标题被重新选入。
- 铁律：**已有投稿记录后不要重命名素材目录**。如必须改名，先核对 `state.done` 与线上 `archives` 双重一致，再补 `done`。

### B 站把标签拆出残缺片段

B 站标签输入框遇到含 `®™©`、空格或特殊符号的标签，会按可识别词拆出残片（如把 `CoroMill®316` 拆成 `oMill 316`）。`upload.js` 的 `addTags` 写入后会回读 `.label-item-v2-content` 并删除不在目标集合的 chip，**新投稿不会出现残片**。

但对**已经发布**的历史稿件，残片只存在于线上，需要 `scripts/fix-tags.js` 单独清理：

```bash
node scripts/fix-tags.js --account account2
```

脚本按 `TARGETS` 数组里的「标题关键字 → 残片文字」逐条：定位 bvid → 删除对应 chip → 保存 → 复核。要用时编辑 `TARGETS`（`key`=标题包含的关键字，`junk`=要删的残片）再跑。脚本 headless 运行，退出码 0 表示全部清理干净、1 表示仍有残留。

### 投稿时封面「假成功」（已修复）

旧 `uploadCover()` 有两个问题：点 `.cover-empty`「添加封面」把本地图加成第二张候选（主封面仍是视频抽帧），且 `return true` 只表示弹窗已关闭。所以日志「封面已设置」不能当证据，平台真实封面看 `Archive.cover`（不是 `pic`）。

现实现：点主封面「封面设置」→ 上传本地 png → 监听 `cover/up` 返回的 URL → 回读主封面 `background-image` 的 hash 必须命中，失败即中止投稿；提交后再查新稿 `Archive.cover`，不命中写 `data/cover-needs-fix.json`。已发布稿件的批量补换流程见上方专章及 `references/cover-replacement.md`。

## 交付检查清单

一次完整交付前逐项确认：

- [ ] `node scripts/status.js` 返回账号在线
- [ ] 演练一条，`logs/debug/` 截图里标题、简介、创作声明、分区、标签、封面六项齐全
- [ ] 投稿日志出现「封面已核验（主封面 hash 命中本地上传）」，提交后出现「平台证据：新稿封面命中本次上传的本地封面」；无「封面未能设为用户提供的图片」中止
- [ ] 日志出现 `标签(5/5)` 这类回读结果，无 `[警告] 未写入的标签`
- [ ] 真实投稿后 `node scripts/archives.js` 能看到新稿件，且分区、定时时间正确
- [ ] 每条素材都有同名 png 封面，无缺封面条目（封面铁律第 1 条）
- [ ] 投稿后已跑 `fix-cover.js --build` + 批量补换 + `--verify`，所有新稿 `status=ok`，或平台封面与本地 png 像素比对 `< 12`（封面铁律第 4 条）
- [ ] 计划任务 `Get-ScheduledTask -TaskName "BiliUploader_*"` 为 Ready

## 用 Playwright MCP 辅助修复（非生产路径）

生产链路是 Windows 计划任务 + 独立 Node 脚本，MCP 不参与其中——MCP 只活在会话内，无人值守场景跑不了。它的价值集中在**B 站改版导致选择器失效后的定位**。

配置方式（写入 `~/.workbuddy/mcp.json` 的 `mcpServers`）：

```json
"playwright": {
  "command": "npx",
  "args": ["-y", "@playwright/mcp@latest",
           "--user-data-dir", "<独立目录>",
           "--output-dir", "<输出目录>",
           "--caps", "vision"]
}
```

要点：

- `--user-data-dir` 必须指向**独立目录**，不要复用上传任务的 `browser-profile`。Chromium 对同一 profile 加独占锁，两者同时运行会有一个启动失败。
- 不要在 MCP 里用 `--storage-state` 复制上传任务的登录态。同一账号在两个浏览器各自持有会话，容易触发异地/多设备风控。
- 该 profile 首次使用时登录一次，之后长期有效。

修复流程：

1. 用 MCP 打开 `member.bilibili.com/platform/upload/video/frame`，人工完成一次登录
2. 按 `references/selectors.md` 逐项核对选择器是否仍命中
3. 定位失效元素后修改 `scripts/upload.js`，用 `--dry --limit 1` 验证
4. 同步更新 `references/selectors.md` 与 `assets/project-template/`，保持文档与代码一致

## 排障顺序

1. 查 `logs/` 当日日志里第一处 `[警告]` 或 `✗ 失败`
2. 查 `logs/debug/` 对应时间戳截图，确认页面停在哪一步
3. 提示未登录 → 重跑 `login.js`
4. 「分区/标签/封面」报失败 → 对照 `references/selectors.md` 核对选择器是否随改版失效
5. 连续失败 3 次中止 → 通常是登录态失效或当日投稿额度用尽
