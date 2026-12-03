# Prism for DeepSeek Harness

Prism is a research bundle for DeepSeek Harness (DSH). One install adds the Prism Research Lead and research tools to the Host, plus the research workbench to DSH Web and Desktop.

## Install

Use the profile you launch with DSH (`desktop`, `web`, or your own profile name):

```sh
dsh plugin --profile desktop add github:imxieZ/dsh-PRISM
```

Replace `desktop` with your profile name if needed, then restart DSH. Configure a model, create a new Workspace for a research project, and select **Prism Research Lead** for the first conversation.

This repository includes the built Host and Client entry points. GitHub installation uses these prebuilt entry points.

If the same profile already has the previous `dsh-prism-research` package, stop DSH and remove that package before installing this one. Keep the same DSH Home, profile, and Workspace directories to resume your research sessions. If the profile uses a custom pnpm store, pass the same `--store-dir` for both commands.

## Remove

```sh
dsh plugin --profile desktop remove dsh-plugin-prism-auto-research
```

Use the same profile name that you used during installation.

## Compatibility

- DeepSeek Harness `0.2.2-rc.5`
- Node.js 24 or later
- DSH Web and Desktop client modules

The bundle uses DSH for sessions, models, workspaces, subagents, jobs, and files. Prism adds research roles, literature and evidence tools, a persistent research graph, and the workbench views.

This directory is generated from the [Prism DSH source repository](https://github.com/imxieZ/dsh-plugin-PRISM-Auto-Research). It does not include the TypeScript source or run install-time build scripts.

## License

The built Client entry point retains the Lucide, Marked, and DOMPurify license notices in its header.
