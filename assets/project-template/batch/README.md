# batch/ — 作者本机自用示例（**非开箱即用**）

> **醒目声明：本目录为作者本机的示例脚本，路径与人名清单需替换，属于「作者本机自用版」，不是对外承诺的能力。**
>
> - 本目录脚本**未做通用化改造**，直接把 `project-template/` 整体复制到别处就跑起来会失败（见下方「已知问题」）。
> - 本技能对外承诺的主链路只有三条：投稿 upload.js、封面补换与核验 fix-cover.js、更换视频 replace-video.js（都在 `scripts/` 下）。这三条与本目录无关，不配置本目录也能完整使用。
> - 台账 / Excel 报表 / 平台快照合并这几项**不作为对外承诺能力**，仅作作者本机自用的参考实现保留在仓库里。

## 使用前提（如确实要跑本目录）

1. 在配置文件 config.json 里填 `sourceRoot`（批量素材根目录）与 `batchPeople`（人名/目录清单数组，元素须与 `sourceRoot` 下的一级子目录同名）。
2. 按下方「已知问题」逐条改本目录脚本。
3. 平台快照 / 计划文件等运行态产物由本目录脚本自行生成，首次运行前为空属正常。

## 已知问题（本机自用版，未通用化）

以下问题**均未修改代码**（按用户裁决：本目录只做文案降级与安全兜底，不重构），仅在此如实列出，供使用者判断与自行修复：

1. **根路径多一级**：`batch/` 下 8 个脚本都写 `path.join(__dirname, '..', '..')` 作为项目根，但本目录就在 `project-template/` 下，正确应为 `path.join(__dirname, '..')`。作者本机能跑是因为脚本原本放在项目的临时目录下（多一级正好对上）。**若把 `project-template/` 复制到独立目录后直接用，需把这 8 处的 `'..', '..'` 改成 `'..'`**，否则报 `Cannot find module`（找不到 lib 目录下的 items.js）。
2. **plan.js 变量先用后声明（原状，已顺带消除）**：原脚本的 `ROOT = BASE.sourceRoot ...` 在 `BASE` 声明之前引用，任何布局下都会 100% 触发 `ReferenceError: Cannot access 'BASE' before initialization`。本仓库为落实「ffprobe 改为读 `cfg.ffprobePath`」，必须把 `BASE` / `OV` / `cfg` 的声明前移，该报错随之消失——**属连带修正，不是重构**；此处保留说明以备回溯，其它脚本若照抄旧写法仍会复现。
3. **平台快照三个路径互不认**：刷新脚本与计划脚本用 `.tmp/inventory/` 下的那份，扫描脚本与合并脚本用本目录下的那份，互相不认。需统一成同一个路径后再串链路。
4. **计划文件缺失时裸崩**：运行脚本、核对脚本、封面抓取脚本都直接 `require('./plan.json')`，文件不存在时报 `Cannot find module` 且零信息量。需先跑计划脚本生成，或在这三处加 `existsSync` 检查并给出明确提示。
5. **make.py 全局变量**：`DATA_TIME` / `PLATFORM_AT` / `PLATFORM_TOTAL` 在 `__main__` 块里赋值，`build()` 直接引用模块级全局。以脚本方式运行能过（同进程），但被 `import` 调用时抛 `NameError`。需改为显式传参。
6. **python 命令硬写**：运行脚本调用像素核验时硬写 `python`。Linux 上多数发行版只有 `python3`，需按平台改，或用环境变量覆盖。
7. **私料已清，但结构未通用化**：人名清单已改为从配置文件 config.json 的 `batchPeople` 读取（不再硬编码），但 `sourceRoot` 下「一人一个一级子目录」这一结构假设仍是作者本机的组织方式；扫描、计划、台账三个脚本的产物字段（人名 / 文件夹）也按此结构设计。

## 如需开箱即用

- 只想投稿 / 换封面 / 换视频 → 完全忽略本目录，只用 `scripts/` 下三条主链路。
- 确实要批量编排与台账 → 按上方「已知问题」逐条改（第 1、3、4 条是必改项，否则链路跑不通），或参考 SKILL.md 的「批量编排、台账与像素终检」章自行重写。

## 文件用途（参考）

```
plan.js              枚举素材根目录候选项，生成当天投稿计划
check.js             按平台稿件列表核对哪些已提交，产出待投清单
run.js / resume.js   按待投清单逐条调 upload.js 投稿（两文件仅日志名不同）
verify-cover.js      抓平台封面，供像素终检脚本使用
verify.py            与本机 png 做 64x64 像素 MAD 终检
refresh-platform.js  刷新平台快照
merge-snapshot.js    把本轮证据并进已有快照，不覆盖历史
scan.js              扫描素材目录并匹配平台状态，生成台账数据
make.py              按人名生成 Excel 台账（openpyxl）
```

依赖：像素核验与台账脚本需要 `openpyxl`、`Pillow`（`pip install openpyxl Pillow`）；4K 探测需要 `ffprobe`（可选，缺失时只跳过 4K 探测并打一行 warning）。