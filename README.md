# Prism Auto Research for DeepSeek Harness

Prism Auto Research 是 DeepSeek Harness（DSH）的科研 Agent 和工作台插件。它把文献调研、研究地图、Idea 管理、实验和论文写作接入 DSH Web 与桌面端的会话视图。

[English](#english) · [问题反馈](https://github.com/imxieZ/dsh-PRISM/issues) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

## 功能

- **论文调研与研究地图**。检索文献，管理论文、研究问题、方法与证据的关系。
- **Idea 与证据审计**。记录研究想法，按版本保留证据及审计结果。
- **实验与写作**。科研主 Agent 可委派阅读、审计、编码和实验子 Agent。在会话中查看实验子 Agent、日志及产物，通过 DSH 工作区文件面板访问论文文件。
- **可选 SSH 执行**。配置 DSH SSH helper 后，可将实验子 Agent 的命令与文件操作放到远端工作目录。

## 安装

需要 DeepSeek Harness `0.2.2-rc.5`。使用独立 CLI 时还需要 Node.js 24 或更新版本。

```sh
dsh plugin --profile desktop add github:imxieZ/dsh-PRISM
```

把 `desktop` 换成实际使用的 profile。重启 DSH，配置模型，再从左侧栏点击 **开启新的研究项目**，选择项目目录并打开 **Prism Research Lead** 会话。

`dsh-PRISM` 提供预构建的 Host 与 Client，安装无需运行构建脚本。安装包名为 `dsh-plugin-prism-auto-research`。

### 升级和卸载

同一 profile 已装旧包 `dsh-prism-research` 时，先关闭 DSH，移除旧包，再运行上面的安装命令。继续使用原来的 DSH Home、profile 和工作区目录，即可恢复已有科研会话。如果 profile 使用了自定义 pnpm store，安装和移除时沿用同一个 `--store-dir`。

```sh
# 移除旧包
dsh plugin --profile desktop remove dsh-prism-research
# 卸载当前版本
dsh plugin --profile desktop remove dsh-plugin-prism-auto-research
```

## English

Prism Auto Research adds a research agent and workbench to DeepSeek Harness (DSH) Web and Desktop. Search papers, connect evidence in a research map, track ideas, delegate experiments, and open logs, artifacts, and paper files in the DSH workspace.

Install the prebuilt bundle with `dsh plugin --profile desktop add github:imxieZ/dsh-PRISM`. Use the profile you launch with DSH, restart, configure a model, and choose **Prism Research Lead** in a Prism research project. The bundle supports DSH `0.2.2-rc.5`. If upgrading from `dsh-prism-research`, remove that package from the same profile first, then reuse the same DSH Home and workspaces.

## Source and notices

The prebuilt bundle is generated from [dsh-plugin-PRISM-Auto-Research](https://github.com/imxieZ/dsh-plugin-PRISM-Auto-Research). Lucide, Marked, and DOMPurify license notices are retained in the built Client.
