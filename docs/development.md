# Development

This app is developed and delivered per the [delivery standard](https://github.com/jakubprzybytek/agent-playbook/blob/main/standards/delivery.md), with the deviations listed at the end: no `dev` stage, every push to `main` goes through `int` to `prod`. This file holds what is specific to this app.

## Stages

| Stage | URL | Notes |
|---|---|---|
| `int` | https://int.claude-ec2.albedoonline.com | the pipeline's test stage; also where changes are tried out before a push. Controls the **real** instance; the test user is read-only |
| `prod` | https://claude-ec2.albedoonline.com | holds the launch template (`infra/ec2.ts`) |

There is only one instance (tag `Name=claude-code`), and every stage controls it: a stage costs only its serverless parts (cents a month), no second instance.

## Run locally

```sh
npm ci && npx sst install
npm run deploy -- --stage int     # try a change on int before pushing (the next pipeline run deploys main over it)
npm run dev -- --stage int        # sst dev: the function on your machine, the site on http://localhost:5173
```

## Tests

| Kind | Command | What |
|---|---|---|
| Type check, lint, unit | `npm run typecheck`, `npm run lint`, `npm test` | the API with EC2/SSM mocked (`aws-sdk-client-mock`), access rules, argument validation, quoting |
| CLI | `cd cli && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` | |
| Integration | `npx sst shell --stage int -- npm run test:integration` | the deployed API as the test user: reads, and refused writes |
| E2E | `npx sst shell --stage int -- npm run test:e2e` | the deployed int site, desktop and phone width |

**The tests only read.** The test user's group `claude-ec2-test` is read-only (`READ_ONLY_GROUPS`, `infra/stage.ts`): the API refuses it every action that changes something, before any AWS call, so a test can never stop the instance or spawn a session while it is in use. The integration tests check that refusal with requests that would be harmless even if they got through. Actions are covered by the unit tests with EC2 and SSM mocked; the instance-side scripts (`remote/`) by trying them on the instance (as root, the way SSM runs them: `base64 -w0 remote/x.sh | base64 -d | sudo bash -s -- args`), and by the CLI.

Test user: `claude-ec2-test@albedoonline.com`, group `claude-ec2-test`, password in the SST secret `TestUserPassword` of `int`. Created once with admin credentials (`scripts/setup-access.sh`; the password is then set on the instance and stored with `sst secret set`, from the [test-user template](https://github.com/jakubprzybytek/agent-playbook/blob/main/skills/sst-app/templates/test-user.md)).

## Delivery

`.github/workflows/continuous-delivery.yaml`, per the standard: checks (app and CLI, `.github/workflows/checks.yaml`) → deploy `int` → integration and E2E tests (read-only) → tag `vM.N` → deploy `prod` from the tag → smoke checks without a login (the site shows this version, the API answers 401 without a token). Releases only go forward; the version is in the site's footer. Rollback: run Continuous Delivery manually from the release tag (`gh workflow run continuous-delivery.yaml --ref vM.N`).

Ask before pushing changes that touch data, resources holding data, access, or cost (the standard, section 5). For this app also:

- anything in `infra/ec2.ts` or `infra/ec2/user-data.sh`: it changes what the next instance is launched with;
- the function's permissions, the boundary, or the access groups: they decide who controls the instance;
- the instance-side scripts in `remote/` that change something on the instance (`spawn.sh`, `close.sh`, `snooze.sh`, `exec.sh`).

## The launch template

`infra/ec2.ts` imports the hand-made template (`lt-09036c7e82f2ca477`, imported at version 8; each change since is a new version) on prod, with `retainOnDelete` and `protect`. Its arguments must stay equal to the template's current version, or a deploy creates a new version (that is the way to change it: edit the arguments or `infra/ec2/user-data.sh`, and the deploy publishes the next version; set `description` to say what changed). A running instance is not affected: the setup script runs once, at an instance's first boot.

What the setup script installs: the tools (AWS CLI, GitHub CLI, Node.js, Claude Code), a swap file, the `claude-tmux` service (Claude Code in the tmux session `claude`), `claude-sessions` (sessions kept across stops: the `claude-sessions` service and the `claude-sessions-save` timer, see [remote/README.md](../remote/README.md#sessions-across-stops)) and the auto-stop timer (`claude-autostop`).

To bring a running instance up to a change in the setup script, apply the changed part by hand as root. The `claude-sessions` part is marked so it can be applied alone: `sed -n '/^# --- BEGIN claude-sessions ---$/,/^# --- END claude-sessions ---$/p' infra/ec2/user-data.sh | sudo bash`, then `sudo systemctl daemon-reload` after changing `claude-tmux.service`'s `ExecStart` the same way (it takes effect at the next boot; never restart `claude-tmux` from a session running in it). It also writes two scripts that run at every boot (`/var/lib/cloud/scripts/per-boot/`): `github-auth.sh` signs `gh` and git in with the token from SSM, then `zz-agent-playbook.sh` clones [agent-playbook](https://github.com/jakubprzybytek/agent-playbook) to `~/agent-playbook` and installs it, or updates an existing checkout (`scripts/update.sh`, which never touches local changes).

## Deviations

- **No `dev` stage.** Changes are tried out on `int` (`npm run deploy -- --stage int`) before a push, and the pipeline deploys `main` over it. One stage less to keep; a stage costs only cents, but `dev` would be a second copy of `int` controlling the same instance.
- **The tests on `int` only read.** `int` controls the one real instance, which is in use while the pipeline runs, so the test user's group is read-only and the API refuses it every action that changes something. Actions are covered by unit tests with AWS mocked.
- **Not everything is in the stack yet (phase 1).** The instance itself, its IAM role and instance profile `claude-code-ec2`, the security group `claude-code-no-inbound`, the key pair and the SSM parameter `/claude-code/github-token` are managed by hand. Phase 2 brings them in. The instance role is the hard part: it deploys every app from the instance, so it can't carry this app's permissions boundary (rule 8 of the CI access standard) and the deploy role must not be able to change it; that needs a decision first.
