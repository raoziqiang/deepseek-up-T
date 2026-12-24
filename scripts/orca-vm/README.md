# Orca Per-Workspace Local Docker (SSH) Environment

This directory defines the `docker-ssh` per-workspace environment recipe referenced by `orca.yaml`.
Each workspace runs in an ephemeral local Docker container reached by Orca over SSH on a random
`127.0.0.1` port with unique per-container SSH host keys.

## First-time setup (or image rebuild)

Make sure Docker Desktop is running and `gh auth status` is authenticated locally (or export
`GH_TOKEN` / `GITHUB_TOKEN`), then run:

```powershell
# 1. Build the base image (node:22-bookworm, openssh-server, git, gh, @openai/codex, repo pre-clone)
.\scripts\orca-vm\docker-ssh-base-snapshot.cmd

# 2. Authenticate Codex interactively via device-auth and commit the auth image layer
.\scripts\orca-vm\docker-ssh-base-auth.cmd
```

For headless / two-step auth (when an assistant starts the container and you run the interactive
login in your own terminal):

```powershell
.\scripts\orca-vm\docker-ssh-base-auth.cmd --start
docker exec -it -u orca deepseek-up-t-orca-auth-setup codex login --device-auth
.\scripts\orca-vm\docker-ssh-base-auth.cmd --commit
```

## Validation

```powershell
# Static wiring check (free)
orca vm recipe doctor docker-ssh --json

# End-to-end create -> validate -> destroy self-test
orca vm recipe doctor docker-ssh --provision --json
```

Inside a workspace running on the container:

```bash
orca vm env doctor --run-setup --json
```

## Notes

- **Credentials & secrets:** Repo-local SSH keys live under `scripts/orca-vm/.ssh/` (gitignored).
  GitHub tokens are never baked into the image or written to disk in the repo; `create`/`resume`
  injects ephemeral GitHub auth into each running container via `gh auth login --with-token` over
  stdin.
- **Periodic re-auth:** Codex device-auth sessions are baked into the local `authImage` Docker
  layer and may expire over time. When Codex reports unauthenticated in new workspaces, re-run
  `.\scripts\orca-vm\docker-ssh-base-auth.cmd`.
- **Host keys:** Base and auth images intentionally strip `/etc/ssh/ssh_host_*`. Each container
  generates unique host keys on first boot, retains them across `suspend`/`resume`, records them
  in `~/.ssh/known_hosts` via trusted `docker exec`, and removes only matching entries on `destroy`.
- **Workspace picker:** Orca's composer reads `environmentRecipes` from the primary checkout, so
  the recipe appears in the "Run on" picker once merged into the primary branch.
