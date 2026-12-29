# claude-ec2

Control the Claude Code EC2 instance (eu-west-1, launch template `claude-code-ubuntu-arm`) from a browser, a phone or a terminal: see its state, start and stop it, postpone its auto-stop, run commands, and start or close Claude Code sessions that you then open in claude.ai/code or the Claude app.

## Layout

| Folder | What it holds |
|---|---|
| `packages/web`, `packages/api`, `infra/`, `sst.config.ts` | The web app: React site, Lambda API, SST stack (with the instance's launch template, `infra/ec2.ts`, and its setup script, `infra/ec2/user-data.sh`) |
| [`cli/`](cli/README.md) | The CLI (Rust): the same from a terminal, plus `attach`, `shell`, `forward` and `launch` |
| [`remote/`](remote/README.md) | The instance-side scripts, shared by the web app and the CLI |
| `scripts/` | One-off setup with admin credentials (`setup-access.sh`) |

## Documentation

- [docs/development.md](docs/development.md): stages, running locally, tests, delivery, the launch template, deviations
- [cli/README.md](cli/README.md): installing and using the CLI
- [remote/README.md](remote/README.md): each instance-side script, its arguments and output
- [infra/github/README.md](infra/github/README.md): the deploy role and its policies

## Status

Live at https://claude-ec2.albedoonline.com (sign-in with the shared Cognito pool; group `claude-ec2`). Open: the instance, its role and security group are still managed by hand ([docs/development.md](docs/development.md#deviations), "Not everything is in the stack yet").

## What the web app does

- **Instance:** state, type, zone; start, stop, resize (when stopped, Graviton types only).
- **Auto-stop and load:** when the instance will stop by itself and why (idle limit or uptime cap), snooze for 1-8 h, load, memory, disk.
- **Claude Code sessions:** the main session and the spawned ones, each with its claude.ai link. **New session** starts `claude --remote-control <name>` in a tmux session on the instance, in a folder you pick, either as a new conversation or as a fork of a recent one, optionally with a first prompt. It shows up in claude.ai/code and the Claude app in a few seconds. **Close** ends it; the conversation is kept and can be forked later. Sessions survive a stop: at boot the main session resumes its own last conversation and the spawned ones that were running come back with theirs ([remote/README.md](remote/README.md#sessions-across-stops)).
- **Claude Code's login:** it lasts about a month. The page warns when it is missing (no session can start) or expires within a week, and logs in without a terminal: open the claude.ai sign-in link it shows, sign in, paste the code. The main session is restarted if it had exited. `claude-ec2 status` shows the login too.
- **Run a command** as `ubuntu`, like `claude-ec2 exec`.
- **The instance's costs this month:** the Claude Code instance's month-to-date costs (running time, disk, public IPv4: told apart by service and usage type, as it is the account's only instance), a bar per day, and a list by month: this month so far with a month-end forecast (the whole days' average for the days left, worked out in the page), then each previous month's total since October 2026. Cost Explorer charges $0.01 a request (one per refresh), so the page keeps the answer in the browser (localStorage) for 6 hours (the previous months for a day) and asks again only after that, in a new month, or on the card's refresh button.

The page shows the last known state at once (kept in the browser) and refreshes it; a spinner in each card's header shows a load in progress, and ↻ refreshes the card.

Not in the web app (use the CLI): an interactive terminal (`attach`, `shell`), port forwarding, launching a new instance.

## How it works

```
browser ── CloudFront (claude-ec2.albedoonline.com) ──┬── S3: the site (React, packages/web)
                                                      └── /api → API Gateway (Cognito JWT) → Lambda (packages/api)
                                                                     │ EC2 API: describe, start, stop, resize
                                                                     ├ SSM Run Command: remote/*.sh on the instance
                                                                     └ Cost Explorer: the instance's costs
```

- The stack is an SST app (`sst.config.ts`, `infra/`). It also holds the instance's launch template (`infra/ec2.ts`, imported from the hand-made one); the instance, its role and security group are still managed by hand (docs/development.md, "Deviations").
- Access: API Gateway checks the Cognito token; the function then requires the group `claude-ec2` (the pool is shared). The function's IAM role can only act on the instance tagged `Name=claude-code`.
- Running a command through SSM is root on the instance, so whoever is in the `claude-ec2` group effectively has a root shell there. Keep that group to yourself.

## Access

Your user in the shared pool (`AlbedoUserPool`, `eu-west-1_IVai0KEAA`) needs the group `claude-ec2`, once, with admin credentials:

```sh
aws cognito-idp create-group --user-pool-id eu-west-1_IVai0KEAA --group-name claude-ec2 \
  --description "claude-ec2: control the Claude Code instance (root on it)"
aws cognito-idp admin-add-user-to-group --user-pool-id eu-west-1_IVai0KEAA --username <your email> --group-name claude-ec2
```
