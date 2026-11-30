# B 站投稿页 DOM 与陷阱速查

投稿页：`https://member.bilibili.com/platform/upload/video/frame`

本文件记录的是**界面现象无法反推出**的、必须从选择器层面解释的问题。改动 `scripts/upload.js` 前先读这一页。

## 通用判定规则

**判断元素是否可见，禁止用 `offsetParent !== null`。** B 站所有弹层都是 `position: fixed`，其内部元素的 `offsetParent` 恒为 `null`，会把打开着的弹窗误判为已关闭——这是导致后续所有点击被遮罩吞掉、且日志显示「成功」的根源。

正确写法：

```js
const vis = (el) => {
  const s = getComputedStyle(el);
  return el.getClientRects().length > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
};
```

## 各字段选择器

| 字段 | 定位方式 | 备注 |
|---|---|---|
| 视频投递 | `input[type=file][accept*="mp4"]`，取第一个 | 页面上有多个 file input，靠 accept 区分 |
| 标题 | `input.input-val[placeholder*="稿件标题"]` | React 受控，须用原生 setter + 派发 `input` 事件，直接 `fill()` 有时不生效 |
| 简介 | `.desc-container textarea` 优先，退化到 `[contenteditable=true]` | 富文本模式需先 `Ctrl+A` 清空 |
| 创作声明 | 见下方「同排控件定位」 | 目标值通常是「内容无需标注」 |
| 分区 | `.select-controller` / 值在 `.select-item-cont` | 见下方「分区」 |
| 标签容器 | `.tag-input-wrp` | 输入框 `.tag-input-wrp input.input-val` |
| 封面上传入口（正确） | `.cover-module-main .cover-img` → `span.edit-text`（「封面设置」） | 改的是**主封面** |
| 封面错误入口 | `.cover-empty`（文案「添加封面」） | 只会**新增一张候选封面**，主封面仍是视频抽帧 |
| 提交按钮 | `span.submit-add` | 见下方「提交」 |

## 同排控件定位（创作声明、分区等下拉）

按标题 `h3` 向上找容器不可靠——相邻表单项常共用一个外层 div，会抓到上一个字段的控件。

改用几何定位：在 `h3` 右侧、垂直中心线相差 40px 以内的 `.bcc-select-input-inner` 中取最近的一个。

```js
const hr = h3.getBoundingClientRect();
// 候选：r.left > hr.right - 30 且 |中心 y 差| < 40，取 dy 最小者
```

## 封面（投稿时直接改主封面，2026-11-11 修正）

**根因（真机探测确认）**：投稿页默认已有主封面槽 `.cover-module-main .cover-img`，其 `background-image` 是视频抽帧的 `data:image/jpeg;base64,...`。点 `.cover-empty`「添加封面」上传本地图后，本地图变成**第二张候选封面**（槽位 1→2，文案「添加封面1」→「添加封面2」，`cover/up` 返回 4:3 / 16:9 两个 URL），**主封面仍是抽帧**。提交时平台保存主封面，于是日志写「封面已设置」、线上却是智能封面，还顺带开启多封面定向分发（`is_ab_cover=1`）。

正确链路（`scripts/upload.js` 的 `uploadCover()` 已按此实现）：

1. 等 `.cover-module-main .cover-img` 出现（视频上传完才有抽帧封面）
2. hover 主封面 → 点 `span.edit-text`「封面设置」（退化：直接点主封面），弹层出现「上传封面」。**弹层是懒加载的**：必须用 `locator.waitFor({ state: 'attached' })` 等 `input[type=file][accept*="image"]` 真正出现，不能用固定 `waitForTimeout(2500)` —— 逐条独立启动浏览器时封面区常还没渲染完，会误报「未找到图片上传控件」，其实弹窗根本没打开。
   `openCoverDialog()`（2026-11-11 二次修正）：最多 4 轮，每轮先 `main.scrollIntoViewIfNeeded()` 把主封面滚进视口，再 hover + 原生点击；若 8 秒内没有 image input，再用 `locator.evaluate(el => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))` 给 `.edit-text` / `.cover-img` 派发 DOM click 兜底；仍不行则 `Escape` 关掉残留浮层再重试，并把每轮 `editVisible`、主封面 boundingBox、是否出现「封面制作 / 上传封面」、image input 数量写进日志 `[封面诊断]`。**症状**：填完标题/简介/标签后页面滚到下方或有残留浮层，坐标点击被接住，DOM 里主封面和「封面设置」都在，但「封面制作」弹窗始终不开、也没有 `image/png` 上传控件。`--dry` 与真实投稿在这一点上会表现不一致，不能只靠 dry 验证
3. `input[type=file][accept*="image"]` → `setInputFiles(用户 png)`
4. 点「完成」/「确认同步」（「完成」是 `div.button.submit`，**不是 `<button>`**；「确认同步」不点则弹层不关、后续全部卡死）
5. **监听 `POST x/vu/web/cover/up` 的响应**，收集返回的 URL；点「完成」后轮询等它返回，别只靠固定 `waitForTimeout`
6. **回读主封面 `.cover-img` 的 `background-image`**：取 URL 里的 32 位 hex，必须命中本次 `cover/up` 返回的 URL。不命中重试一次，两次都不中就**中止投稿**（fail-closed），绝不退化成默认帧
7. 提交成功后用 `x/web/archives?keyword=<标题>` 取新稿 `Archive.cover`，hash 再核一次；不命中写 `data/cover-needs-fix.json`

判定「弹层已关」用 `coverUiOpen()`：页面上不再存在文本恰为「完成」「确认同步」「封面制作」的可见元素。**但这只说明弹窗关了，不能代替第 6 步的 hash 回读**；`upload.js` 旧日志「封面已设置」不能作数。

平台证据（`Archive.cover`）、「投稿必须使用用户提供的封面」这条长期规则，以及投稿前后的检查/补换闭环，见 `references/cover-replacement.md` 第 1、9 节。

## 分区（滚动列表）

- 触发：点 `.select-controller`
- 面板项：`p.item-cont-main`，文本形如「科技数码」「知识」「vlog」「生活兴趣」，是**主分区**名
- 列表可滚动，目标项常常在视口外 → 必须 `scrollIntoViewIfNeeded()` 再 `click()`；用 `evaluate` 里按文本找并 `el.click()` 会因元素不可见而无效
- 写完后回读 `.select-item-cont` 文本校验，B 站会自动识别并覆盖成别的分区（例如识别成「vlog」），不校验就会投错区

## 合集（加入合集）

- 控件：`.video-season .season-enter`（默认文案「请选择合集」）。**只有选中视频文件后才会渲染**，空白投稿页找不到，别在投递文件前查。
- 点击 `.season-enter` 打开下拉 `.season-dropdown`；选项是 `.season-content .seasons .season-item`，名称在 `.season-item-title`。
- 选项文本形如「122 刀具」——**前缀数字是该合集内的视频数，不是名字**，按名称做 `includes` 匹配，不要用全等。
- 选中后 `.season-enter-text` 变为「122 刀具」，回读 `includes(名称)` 校验。
- 首批渲染约 50 项；目标在深处时把 `.season-dropdown .season-content` 滚到底再找。
- 下拉顶部有 `.season-add`「创建合集」，目标不存在时可点它新建（当前脚本只选不建）。
- 配置项 `collection`（默认「刀具」）；留空则跳过。

## 定时发布（仅 5 分钟粒度）

- 开关：`.time-switch-wrp .switch-container`，已开时 class 含 `active`，重复点击会关掉
- 日期：`.date-picker-date .date-show`，点击展开日历；日历在 `.date-picker-date-wrp` 内部渲染，**不是** body 下的 popper
- 时间：`.date-picker-timer .date-show`，点击展开两列列表
- 时间选项：`.time-picker-panel-select-item`，**左右两列共用同一个类名**，只能靠 `boundingBox().x` 区分——最小值附近为小时列，偏移 40px 以上为分钟列
- 分钟只能选 `00/05/10/.../55`。需要 1–2 分钟间隔连发时，改用 `publishMode: immediate`
- 选完读回 `.date-show` 校验；不一致则重试，最多 3 次

## 提交

`span.submit-add` 必须用**原生鼠标点击**（`locator.click()`）。在 `evaluate` 里 `el.click()` 不会触发 Vue 的提交逻辑，表现为「点了没反应、无任何提示」。

点击后 40 秒内轮询判定：出现「投稿成功／稿件投递成功／提交成功」文本，或 URL 离开 `upload/video/frame`。

注意：页面上另有「上传成功」toast（指视频文件上传），**不要**把它当作投稿成功。

## 查重接口

```
GET https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=50
```

返回 `data.arc_audits[].Archive.title`。投稿前先拉一遍，标题已存在则跳过，避免重复投。

`state` 含义：`0` 已发布，`-40` 定时待发布，`-30` 审核中。

## 症状对照表

| 现象 | 真实原因 |
|---|---|
| 日志「封面已设置」但线上是智能封面/抽帧 | 点的是 `.cover-empty`「添加封面」，只加了第二张候选，主封面仍是抽帧（见「封面」节） |
| 弹层明明开着却判定已关 | 用了 `offsetParent` 判可见，`position:fixed` 弹层恒为 `null` |
| 封面报「未找到图片上传控件」 | 弹层懒加载还没渲染完就查 input；固定 `waitForTimeout` 太短。改 `waitFor` 等控件出现 + 重试点击 |
| 封面报「封面弹窗未打开（主封面区尚未可交互）」 | 填完表单后页面滚到下方或有残留浮层，坐标点击被接住。先 `scrollIntoViewIfNeeded`，再用 DOM click 兜底 + `Escape` 关浮层重试；`--dry` 可能不复现 |
| 点「完成」无反应 | 「完成」是 `div` 不是 `button` |
| 封面设好但后续分区/标签全失败 | 「确认同步」没点，弹层遮罩仍在 |
| 分区选完又变回 vlog | B 站自动识别覆盖，缺回读校验 |
| 分区点击返回成功但值没变 | 面板项在滚动区外，`el.click()` 无效 |
| 标签少了几个 | B 站会静默吞标签，必须回读 `.label-item-v2-content` 后补写 |
| 点立即投稿毫无反应 | 用了 JS `click()`，必须原生鼠标点击 |
| 先传的几条都正常，后面连续失败 | 登录态失效或当日投稿额度用尽 |
| 脚本报「已有任务在运行」但没在跑 | `data/run.lock` 残留，删掉即可；正常退出会自清理 |

## 编辑页（更换视频 / 修改已发布稿件）

编辑页：`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=XXX`
合集管理：`https://member.bilibili.com/platform/upload-manager/ep`

「更换视频」只换 mp4 文件，**保留 BV 号、播放量、评论、合集归属**；与「删了重传」相反，后者会丢一切。

### 合集编辑页（抓单集 → BV 映射）

进创作者中心「合集管理」→ 点目标合集卡片（如「18 课程 - 机械基础 - 连续旋转传动」）的「编辑」→ 编辑合集页。单集表格是 **SPA**，`document.querySelectorAll('tr')` 找不到行，要按 class 取：

| 元素 | 定位 | 备注 |
|---|---|---|
| 单集行 | `div.ep-table-tr` | 一页全加载（数百条），**无需翻页** |
| 稿件 BV | `a.ep-section-edit-video-list-item-archive-title` 的 href，`//www.bilibili.com/video/BV...` | 取 `BV[0-9A-Za-z]+`；**不是** `tr` 里的文本 |
| 单集序号 | `.title-text-content` 文本开头数字 | 匹配键；文件名其余文字可与线上标题不同 |
| 「编辑」按钮 | 文本恰为「编辑」的元素（可能是 `a`/`span`，不是 `<button>`） | 用于从合集卡片进入编辑合集页 |
| 「编辑稿件」 | `span.ep-section-edit-video-list-item-operate-btn` | 点击跳到稿件编辑页（`?type=edit&bvid=`） |

WBI 接口（`season/list`、`seasons_v2`、`space/channel/list`）需签名，裸 `fetch` 拿不到，必须走创作者中心 UI 渲染抓取。

### 稿件编辑页（上传新文件并提交）

| 元素 | 定位 | 备注 |
|---|---|---|
| 「更换视频」按钮 | `div.file-item-content-operate`（refresh 图标） | 点它进入替换态 |
| 视频 file input | `input[type=file][accept*="mp4"]`，取**可见**的那一个（`offsetParent !== null`） | dropzone 覆盖层；`setInputFiles` 直接喂，不必点系统文件框 |
| 提交按钮 | `span.submit-add`（与投稿页**同一个类**） | **必须原生鼠标点击**（见上「提交」节）；在 `evaluate` 里 `el.click()` 静默无效 |
| 确认弹窗 | 文本为「确定」/「确认」的 `.bcc-button--primary` | 「更换视频后…推荐数据积分将三日生效」，点之继续 |
| 成功标志 | 文本「**稿件投递成功**」 | **不是**「上传完成」（后者只是文件上传 toast） |

要点：进编辑页后先 `waitForFunction` 等 video file input 出现再操作（上传器 SPA 偶发未挂载完，否则报「未找到视频 file input」）；上传后状态恒为「上传完成」、**无「转码完成」提示**，无需等转码即可点「立即投稿」（转码在投稿后服务端进行）；单条失败自动重试 1 次（重载页面），失败项写 `replace-state.json.failed` 不写 `done`，下批自动补跑。
