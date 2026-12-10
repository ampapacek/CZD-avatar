# Deployment

This describes the pull-based deployment in `deploy/`. Whether a particular server uses it is set up per server. The commands below change the deployment or the server's configuration; adapt them to your server.

## How it works

The server pulls; nothing pushes to it. A systemd timer runs `deploy/deploy.sh` every minute. When the `production` branch on GitHub points at a new commit, the script:

1. checks the commit out, unless tracked files were edited by hand on the server (then it refuses and says so),
2. reinstalls the dependencies if `pyproject.toml` or `uv.lock` changed,
3. restarts the app's systemd service and waits up to 90 seconds for `/settings` to answer,
4. if the app does not come up, goes back to the previous commit and skips the bad one until the next push.

`.env`, `data/` and other untracked files are left alone, including the server's instance config (`INSTANCE_CONFIG_PATH`, usually `data/instances/<server>.toml`), which is copied there by hand. Without a valid one the app does not start, so the health check fails and the deploy rolls back.

The install command (`INSTALL_CMD`, default `uv pip install --quiet --python .venv/bin/python -e .`) installs no extras. A server whose instance config has a local retriever or a `[reranker]` sets it in `deploy/deploy.env`, for example `INSTALL_CMD="uv pip install --quiet --python .venv/bin/python -e .[rerank]"`; otherwise the app refuses to start and the deploy rolls back. `uv pip install` does not remove packages the server already has.

## Deploying

Push to `main` first and wait until the `Tests` workflow has passed for that commit; a GitHub ruleset lets `production` take only commits whose `python` and `frontend` checks passed. Then, from any machine with push access:

```bash
git push origin main:production                         # what is on main
git push origin <sha>:production                        # an older commit, keeping production behind main
git push --force-with-lease origin <sha>:production     # roll back
```

Watch it on the server with `journalctl -u avatar-deploy -f`.

## One-time setup on a server

In the checkout the app runs from:

```bash
git remote set-url origin https://github.com/ampapacek/CZD-avatar.git
git pull                                # brings in deploy/
cp deploy/deploy.env.example deploy/deploy.env   # optional: only for settings that differ
sudo deploy/install.sh                  # units + sudoers rule for this checkout and your user
sudo -n systemctl restart czdemos.service   # must work without a password prompt
```

`deploy/install.sh` writes `avatar-deploy.service`, `avatar-deploy.timer` and `/etc/sudoers.d/avatar-deploy` with the checkout's path and the user who ran `sudo`, then enables the timer. `deploy/install.sh --dry-run` prints them without installing anything.

Per-server settings go in `deploy/deploy.env` (untracked; see `deploy/deploy.env.example`): the branch to follow (`DEPLOY_BRANCH`, default `production`), the app's systemd service (`SERVICE`, default `czdemos.service`), the health-check URL (`HEALTH_URL`, default `http://127.0.0.1/settings`), the path to `uv` (`UV`) and `INSTALL_CMD`. The timer's service loads that file; `deploy.sh` finds its checkout from its own location. Re-run `sudo deploy/install.sh` after changing `SERVICE` or moving the checkout.
