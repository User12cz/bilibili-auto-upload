# 稿件管理助手（B 站投稿 / 封面合规 / 台账（本机自用））

一套面向 **B 站个人创作者与内容团队** 的本地稿件管理工具，封装成 WorkBuddy / Claude Code 可安装的 Skill（SKILL.md 格式）。它把"批量填表投稿、封面合规替换、稿件状态台账（本机自用）"这些重复劳动自动化，人工只需在平台风控验证时介入一次。

> 这是**个人自用**项目，不是公共服务。仓库现已公开，可自由阅读与克隆；使用与分发规则见 `LICENSE` 与 `ACCESS.md`。

## 能做什么

- **批量投稿**：把本地视频按同名三件套（mp4 + png 封面 + 可选 txt 简介）批量投递到创作中心，支持定时错峰 / 立即投稿、标题与简介生成、标签、分区、合集。
- **封面合规（核心）**：强制使用用户提供的 png，禁止智能封面 / 抽帧 / AB 实验；带平台封面像素核验（MAD<12）与批量补换闭环，含限流治理。
- **更换视频**：对已发布稿件只替换 mp4，保留 BV 号、播放量、评论与合集归属。
- **台账与报表**：按人名目录生成 Excel 台账（发布 / 定时 / 未发布状态 + 问题标记），可导出每日发布数据报表（**作者本机自用**，不随技能分发为通用能力，需自行改写 `batch/` 路径）。
- **断点续跑 / 多账号隔离**：失败可续跑，账号凭据各自隔离在本地 profile。

## 不能做什么（请先确认）

- 无法绕过 B 站风控。登录态过期或触发滑块 / 手机验证时必须人工处理一次。
- 定时发布最小粒度 5 分钟。
- 单日投稿上限由 B 站账号等级决定，超限该条失败属正常。
- 平台接口只返回最新 1000 条，早期稿件需靠本地快照合并才能正确统计。

## 安装

### WorkBuddy（桌面端）
1. 下载本仓库 ZIP（或从 Releases 下载对应版本源码包）。
2. 打开 `技能 → 添加技能 → 上传技能`，选择 ZIP。
3. 在 `已安装` 中启用，新开任务即可调用。

### Claude Code / 其他 Agent
本仓库根目录即标准 Skill 结构（`SKILL.md` + `assets/` + `references/`）。按 Agent 的 skills 安装方式指向本目录即可。

## 前置条件

### 系统要求

- **仅支持 Windows 10 及以上**。启动脚本 `run-daily.bat` / `run-catchup.bat`、计划任务、`chcp` 编码、
  `tasklist` 进程检测、`%LOCALAPPDATA%` 凭据路径均为 Windows 专有实现。
- macOS / Linux 需自行改写启动脚本与进程检测逻辑，作者未验证。

### 运行时与依赖

| 依赖 | 版本 | 是否必需 | 用途 |
|---|---|---|---|
| Node.js | 18+（推荐 20 LTS） | 必需 | 三条主链路全部脚本 |
| `playwright` | ^1.64.1 | 必需 | 浏览器自动化（`package.json` 已声明） |
| Chromium 内核 | 随 playwright | 必需 | `npx playwright install chromium` |
| Python | 3.9+ | **仅 batch/ 需要** | `batch/make.py`、`batch/verify.py` |
| `Pillow` | >=9.0.0 | **仅 batch/ 需要** | 封面像素比对（MAD<12）的执行依赖 |
| `openpyxl` | >=3.0.0 | **仅 batch/ 需要** | Excel 台账生成 |
| `ffmpeg` / `ffprobe` | 任意版本 | 可选 | 仅 4K 自动识别；缺失只跳过【4K】前缀，不报错 |

> Python 依赖清单见 `assets/project-template/requirements.txt`，装法 `pip install -r requirements.txt`。
> **三条主链路（投稿 / 换封面 / 换视频）是纯 Node 实现，不需要 Python。**

## 首次部署（本地项目目录）

1. 复制 `assets/project-template/` 全部内容到独立工作目录（勿放系统盘根目录）。
2. 安装 Node 依赖：`npm install` + `npx playwright install chromium`。
3. 修改 `config.json`：
   - `sourceDir`：素材绝对路径（**必须改**，占位符 `<...>` 不改会在第一步就报错退出）
   - `category`、`defaultTags`：分区与默认标签
   - `sourceRoot`、`batchPeople`：仅使用 `batch/` 时需要（见该目录 `README.md`）
   - `ffprobePath`：仅需要 4K 自动识别时填 ffprobe 绝对路径，否则走 PATH
4. `node scripts/login.js` 扫码登录一次，凭据落在本地 `browser-profile/`。
5. `node scripts/status.js` 确认在线；`node scripts/upload.js --dry --limit 1` 演练一条，核对 `logs/debug/` 截图。
6. 批量日更/台账才需要 `batch/`：先 `pip install -r requirements.txt`，
   再读 `assets/project-template/batch/README.md`（**该目录为作者本机自用示例，路径需自行改写，非开箱即用**）。

## 目录结构

```
SKILL.md                          技能说明（触发条件、流程、坑位）
references/
  cover-replacement.md            封面替换专章
  selectors.md                    投稿页选择器与症状对照表
assets/project-template/
  scripts/                        投稿、换封面、换视频、登录、状态等脚本
  lib/                            配置、素材枚举、标题/简介/标签生成
  batch/                          批量编排、核验、台账、快照合并脚本
  config.json                     配置模板
```

## 授权与限制

见 `LICENSE`。**禁止未经授权的商业使用、转售、或作为服务对外提供。** 使用前请自行确认目标平台的服务条款与内容合规要求；因违规使用导致的账号风险由使用者自行承担。

## 版本

- 2026-11-29：同步 4K 标题前缀、简介去空行、封面现下载兜底、批量台账链；公开发布版。
