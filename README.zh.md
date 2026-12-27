# dsh-ptc-lite

把 DeepSeek Harness 的 PTC-Lite 模式打成一个可安装的包：`ptc-lite` 与
`ptc-lite-cordis` 两个 Agent 预设、系统提示裁剪、紧凑的工具结果，以及 Windows 上
文件写入瞬时失败的自动重试。

[English](README.md)

## 环境要求

- DSH `>=0.2.3-alpha.3`。
- **Windows：** 需要 `dsh-bash-native`。预设自带原生 bash，装不上时会在挂载阶段直接
  失败，而不是提供一个每次调用都报错的 `bash`。POSIX 上不需要、也不会安装它。
- 部署方的输出预算要放得下预设的读取上限：profile 的 patch 文件里
  `spill-policy: maxInlineTokens: 55000`。保持默认值时，大文件读取会被下游再裁一次。

## 安装

```console
dsh plugin --profile web add dsh-ptc-lite
dsh plugin --profile web add dsh-bash-native   # 仅 Windows
```

然后在模式菜单里选择预设，或在 profile 里设为默认（`@deepseek-ai/dsh-agent-preset-registry`
→ `selectedDefault: ptc-lite`）。

- **新建会话**才会生效；已经开着的会话保持原预设，直到它自己切换。紧凑结果按 Agent
  注册，所以旧会话看到的仍是宿主的结构化工具返回值。
- **升级：** 再执行一次同样的 `add` 命令。
- **卸载：** 先切到别的预设。直接移除本包会让 `selectedDefault: ptc-lite` 指向一个
  已不存在的预设。
- **本地开发：** 改为链接本仓库（`dsh plugin --profile web add
  D:\Koracan\source\typescript\ptc-lite`），改动在宿主重启或文件重命名后生效。

## 给模型的行为约定

| 方面 | 行为 |
|---|---|
| 模式 | PTC：模型写程序，在 `run_code` 里调用工具。去掉 `goal`、`todo`、计划模式、`present` 与工作流。 |
| `run_code` 超时 | 600 秒（运行时上限），而不是 120 秒。 |
| 文件修改 | 只有 `apply_patch`——建、改、删、移动，一次调用一张 diff。`edit` 与 `write` 已关闭。 |
| `read` | 带行号 `N⇥text` 的默认视图，单次最多 8,000 行 / 200 KB。`format: 'raw'` 返回逐字节的原文切片，用于写回。 |
| `grep` / `glob` | 40 条匹配（每文件最多 5 条，按路径排序）/ 60 条路径，另有计数头和“搜索范围过宽，请缩小”。想看更多就缩小范围重跑。 |
| 长 `bash` / `job_output` | 6,000 / 4,000 字符的窗口，附完整日志的落盘路径。每次 `job_output` 读取都会先追加到 `<session>/jobs/<job_id>.log`，模型可以去读。 |
| Windows 写入 | `ReplaceFileW EIO (Win32 1175)` 最多重试 5 次（0.3 s → 4 s 退避，约 8 秒）；其他错误立即失败。默认只作用于 `ptc-lite` 与 `ptc-lite-cordis` 两个预设；把宿主行 `fs-retry` 的 `config.allPresets` 设为 `true` 即可作用于所有预设。 |
| 系统提示 | 去掉若干段，包括 `harness:source` 与 `ui:deliverable-file-references`。 |

## 两个预设

`ptc-lite` 用于工作区开发。`ptc-lite-cordis` 在此基础上多了改造 Harness 本身所需的
东西：定制化人格、`cordis_inspect`、实时的插件管理与插件市场工具，并保留 Web 界面
段落。其余完全相同。

## 目录结构

```
cordis.patch.yml            bundle 的 patch 层（预设、插件行、运行时覆盖）
trim-system-prompt/         系统提示段落裁剪
compact-search/             紧凑工具结果（渲染器 + 按 Agent 注册的影子工具）
fs-retry/                   Windows 写入重试
locale/, */locale/          插件管理器的展示元数据
```

## 出问题时

- **Windows 上没有 `bash` 工具** —— 缺 `dsh-bash-native`。这是刻意失败，不是降级。
- **工具结果是对象而不是紧凑字符串** —— 该会话是安装之前创建的，新开一个会话。
- **大文件 `read` 仍然被截断** —— 部署方的 `spill-policy: maxInlineTokens` 还是默认值。
