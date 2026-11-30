# Prism for DeepSeek Harness

Prism is a research bundle for DeepSeek Harness (DSH). One install adds the Prism Research Lead and research tools to the Host, plus the research workbench to DSH Web and Desktop.

## Install

Use the profile you launch with DSH (`desktop`, `web`, or your own profile name):

```sh
dsh plugin --profile desktop add github:imxieZ/prism
```

Replace `desktop` with your profile name if needed, then restart DSH. Configure a model, create a new Workspace for a research project, and select **Prism Research Lead** for the first conversation.

This repository includes the built Host and Client entry points. GitHub installation does not run a build script or request permission to run one.

## Remove

```sh
dsh plugin --profile desktop remove dsh-prism-research
```

Use the same profile name that you used during installation.

## Compatibility

- DeepSeek Harness `0.2.2-rc.5`
- Node.js 24 or later
- DSH Web and Desktop client modules

The bundle uses DSH for sessions, models, workspaces, subagents, jobs, and files. Prism adds research roles, literature and evidence tools, a persistent research graph, and the workbench views.

This repository contains the ready-to-install bundle. It does not include the TypeScript source or run install-time build scripts.

## License

Marked, DOMPurify, and Lucide license notices are included beside their vendored assets under `dsh-workbench/src/`.
