# Commands

Run all commands from the project root through the `./.ai-harness` bootstrap script:

```bash
./.ai-harness <command> [arguments]
```

`./vendor/bin/ai-harness` accepts the same commands. Use it only when `.ai-harness` does not exist yet, for example before `init`.

With a [global installation](installation.md#global-installation), `ai-harness` on `PATH` accepts the same commands. Run `ai-harness init --global` once per project to create the agent integrations and an ignored `.ai-harness.config.global`. Subsequent `init` and `update` commands retain global mode, including in linked local worktrees.

## Configure agents with parameters

Every harness configuration key is available on `init`. For example:

```bash
ai-harness init --global --agents=codex,claude \
  --runtime=yerd --php-version=8.5 --site-secure=true \
  --sail-services=mysql,redis \
  --local-env=FORWARD_DB_PORT=3308 \
  --local-env=CUSTOM_FEATURE_ENABLED=true \
  --cloud=true --cloud-services=mysql,redis \
  --cloud-migrate=true --cloud-seed=false --cloud-build=true --cloud-browser=false
```

This generates configuration without provisioning resources. Parameters override process variables and inherited files; omitted parameters keep their effective values. Agent selections are saved in the selected agents' configuration, rather than copied into harness config files or Laravel `.env`. A new session in that agent receives the settings. Select **Laravel AI Harness (Codex)** in the app for Codex worktree automation. `--agents=claude` works without Codex files.

| Configuration key | Parameter |
| --- | --- |
| `runtime` | `--runtime=native\|herd\|valet\|yerd\|sail` |
| `env_source` | `--env-source=example\|primary` (source for a missing local `.env`) |
| `sail_services` | `--sail-services=mysql,redis` (empty: full stack for Sail PHP, no containers for host PHP) |
| `agents` | `--agents=codex,claude` or repeated `--agent=codex --agent=claude` |
| `site_secure` | `--site-secure=true\|false` |
| `php_version` | `--php-version=8.5` (empty preserves the site's selection) |
| `database_provision_username` | `--database-provision-username=local_admin` |
| `database_provision_password` | `--database-provision-password=...` |
| `database_parallel_processes` | `--database-parallel-processes=4` (0–64) |
| `db_connection` | `--db-connection=auto\|sqlite\|mysql\|mariadb` or `--database=...` |
| `worktrees` | `--worktrees=true\|false` |
| `cloud` | `--cloud=true\|false` |
| `cloud_services` | `--cloud-services=mysql,redis` (empty selects SQLite) |
| `cloud_migrate` | `--cloud-migrate=true\|false` |
| `cloud_seed` | `--cloud-seed=true\|false` (requires cloud migrations) |
| `cloud_build` | `--cloud-build=true\|false` |
| `cloud_browser` | `--cloud-browser=true\|false` |
| `local_env.<VARIABLE>` | Repeat `--local-env=NAME=VALUE`; `--local-env=NAME=` explicitly clears it |

Boolean settings take an explicit value. Empty lists use `--sail-services=` or `--cloud-services=`. Empty `--agents=` disables the current integrations and writes no agent environment. Use either `--agents` or repeated `--agent` flags; don't combine them. `--database` and `--db-connection` are aliases and cannot be combined. Duplicate local variables fail before files are generated. Local values are literal data, split at the first `=`; quote the entire argument when the shell might expand its value.

`--migrate` and `--build` remain separate opt-ins for **local** Codex worktree setup, requiring Codex with `worktrees=true`. Omit these flags when regenerating to disable them. They are independent of `--cloud-migrate=true` and `--cloud-build=true`, which affect cloud setup. `setup --migrate --build` can also run the local steps directly; plain `setup` does neither.

With `--worktrees=false`, Codex still receives command settings but the generated worktree environment is removed. Claude receives command settings even when worktree and cloud hooks are disabled. See [agent configuration](configuration.md#codex-environment-example) and [host MySQL](local-environments.md#existing-host-mysql-or-mariadb).

## Runtime commands

These commands run a tool in the configured runtime. Refer to [Runtimes](configuration.md#runtimes) for the exact command that each runtime uses.

| Command | Runs |
| --- | --- |
| `./.ai-harness artisan <args>` | Artisan |
| `./.ai-harness test <args>` | `artisan test` |
| `./.ai-harness composer <args>` | Composer |
| `./.ai-harness php <args>` | PHP |
| `./.ai-harness npm <args>` | npm |

Examples:

```bash
./.ai-harness artisan migrate
./.ai-harness artisan make:model Post --migration
./.ai-harness test --filter=ExampleTest
./.ai-harness test --parallel
./.ai-harness composer require laravel/sanctum
./.ai-harness php -v
./.ai-harness npm run build
```

The harness sends the arguments as an argument array. It does not use a shell command string. Options, spaces, and shell metacharacters go to the tool without change.

Runtime commands always operate in the current directory.

## Project file commands

| Command | Description |
| --- | --- |
| `init` | Create `.ai-harness.config` when no configuration file exists. Then write all managed project files. |
| `update` | Write all managed project files again from the installed package release. Like `init`, it creates `.ai-harness.config` only when no configuration file exists. |
| `doctor` | Check the configuration, the runtime tools, and the managed files. Returns a non-zero exit code when a check fails. |

`init` and `update` do not install dependencies, start containers, create databases, or select/change Git branches or worktrees. Global initialization maintains local Git exclusion rules. Refer to [Installation](installation.md#init-and-update-scope).

### `doctor` output

`doctor` shows the detected environment, runtime, services, and agents. Then it shows one line for each check:

```text
Environment: local
Runtime: herd; services: sail; agents: codex, claude
OK .ai-harness bootstrap is executable
OK Laravel artisan entrypoint exists
OK Configuration loaded from .ai-harness.config
OK Automatic Composer refresh hooks are installed
OK Laravel Herd is available
OK Inferred Sail services are available
OK COMPOSER_AUTH is valid for http-basic (repo.example.com); github-oauth (github.com)
OK Agent instructions are installed
OK Codex local environment is installed
OK Claude hooks are installed
```

The `COMPOSER_AUTH` line shows only when the variable is set. Refer to [Private packages](private-packages.md).

For each `FAIL` line, refer to [Troubleshooting](troubleshooting.md).

## Environment commands

| Command | Local behavior | Cloud behavior |
| --- | --- | --- |
| `setup` | Prepare the current checkout. | Same as `cloud setup`. |
| `cleanup` | Remove only resources that the harness owns. | Same as `cloud cleanup`. |
| `up` | Start the configured Sail services. | Same as `cloud setup`. |
| `down` | Stop the configured Sail services. Volumes stay. | Do nothing. Services stay available for resumed sessions. |

Refer to [Local environments](local-environments.md) for the details of each step.

## Herd and Valet maintenance

| Command | Description |
| --- | --- |
| `./.ai-harness prune-herd` | Find Herd sites whose checkout no longer exists, and remove them after you confirm. |
| `./.ai-harness prune-yerd` | Inspect generated Yerd links with missing targets; confirm each removal. |
| `./.ai-harness prune-valet` | Find Valet sites whose checkout no longer exists, and remove them after you confirm. |

Refer to [Remove orphaned Herd sites](local-environments.md#remove-orphaned-herd-sites) and [Remove orphaned Valet sites](local-environments.md#remove-orphaned-valet-sites).

## Cloud commands

| Command | Description |
| --- | --- |
| `./.ai-harness cloud setup` | Prepare a cloud checkout. |
| `./.ai-harness cloud maintain` | Prepare a checkout again after the provider restores a cache. |
| `./.ai-harness cloud cleanup` | Remove only the owned testing databases. Development data stays. |

The `.ai-harness-cloud` script accepts `provision`, `setup`, `maintain`, and `cleanup`. `provision` installs system packages. The other actions call the cloud commands above. Refer to [Cloud environments](cloud.md).

## Hook command

```bash
./.ai-harness hook claude <event>
```

Claude Code calls this command from the hooks in `.claude/settings.json`. You do not run it yourself. Refer to [Coding agents](agents.md#claude-code-hooks).

## The `--path` option

`init`, `update`, `doctor`, `setup`, `cleanup`, `up`, `down`, `prune-herd`, `prune-valet`, `prune-yerd`, and `cloud` accept `--path=/path/to/project`. Use it to operate on a different project directory:

```bash
./vendor/bin/ai-harness doctor --path=/path/to/project
```

The default is the current directory.

## Preview

Run `ai-harness preview` from the root of a trusted project with Node 22.15+,
Playwright 1.48+, Chromium and a project adapter. For a project-local installation
use `vendor/bin/ai-harness preview`. The command reads the literal HTTPS
`.test` APP_URL and APP_ENV=local from the project .env and executes
`dev/preview.mjs` with the project's Playwright installation.

### Machine settings

Local is the default. To automatically start Expose for previews on a remote
development machine, configure the user account once, outside the project:

```bash
config="${XDG_CONFIG_HOME:-$HOME/.config}/ai-harness"
mkdir -p "$config"
printf '%s\n' remote > "$config/preview-mode"
```

The first applicable setting wins:

1. `ai-harness preview --local` or `ai-harness preview --remote`.
2. `AI_HARNESS_PREVIEW_MODE=local` or `AI_HARNESS_PREVIEW_MODE=remote`.
3. The `preview-mode` file containing `local` or `remote`.

Unknown values stop the command. Use `--local` for internal checks. Ordinary
test commands do not start a tunnel. The original lower-level invocation
`node /path/to/bin/preview.mjs https://project.test` always checks the supplied
origin directly and never starts Expose, even on a remote machine.

### Remote operation

Only run a remote preview when authorized to expose the entire demo site.
Use isolated demo data, disable debug output and limit forwarded-header trust
to the local proxy. Restrict access to the Expose inspection dashboard and
its captured traffic before sharing. Discarding CLI output does not disable
the client's request history. Expose 4.2.0 can listen on all IPv4 interfaces.
Verify network access restrictions before using signed links. Install and
configure Yerd and Expose on the same machine.
The project must check the Yerd checkout and verify a fresh checkout-specific
challenge on the public origin in `preflight` before accepting a tunnel.
Never send a signed login to a guessed host.

The runner checks the project and local HTTPS response first, reads Yerd's
loopback DNS listener, starts Expose and repeats preflight on its HTTPS
`*.sharedwithexpose.com` origin. Browser checks then run through the tunnel.
The adapter has three minutes to load and finish its initial preflight before
the tunnel starts. A separate three-minute deadline runs from Expose startup
until handoff. Cancelling during verification stops the worker and tunnel
and exits with an error without printing a login link.
A supervisor runs the remote adapter in a worker so blocking project code
cannot delay tunnel shutdown. When PHP remains the parent, the supervisor
checks that it is still running even after handoff. WebSockets must use
WSS on the same host and port as the preview.
After the exercise the runner allows up to ten seconds for pending assets,
XHR and fetch calls to finish. Failures through browser shutdown block handoff.
Failure stops the tunnel without returning a local fallback. Keep the command
running while using the link. Ctrl+C stops the foreground tunnel. Closing
the tunnel does not revoke authenticated sessions.

The project adapter must export three functions. Throw on failure and keep
stdout and stderr silent. Capture child process output privately.

- `preflight(origin)` checks the local environment, worktree, trusted host,
  active database, required API configuration, user role and test data.
- `mint(origin)` returns a Laravel temporary signed HTTPS URL with `expires`
  and `signature`. Each call must target the same account and action.
- `exercise(page, origin)` verifies the signed-in identity and role, opens a
  representative protected record through the UI and verifies the result
  and session on the destination page. Use read-only actions.

The runner uses a fresh browser context with service workers blocked. For
`.test` hosts it verifies the loopback server's TLS certificate against the
system CA store and hostname before allowing that leaf public key in the
temporary Chromium process. An untrusted local certificate stops the check.
Public hosts use normal browser trust. Serve assets from the same HTTPS origin. Unset `DEBUG` and `PWDEBUG` before use.
The command exits nonzero on failure and reports a stage. Adapters can set
`error.code` to `WORKTREE`, `DATABASE`, `API`, `DATA`, `ASSETS`, `ROLE` or
`SESSION` for more detail. Fix the issue and rerun the command.

On success stdout contains only the fresh handoff URL. Treat it as a secret.
Do not log, record, commit or open it during validation. Only the diagnostic
link is opened. The runner retries once at the next second if Laravel
generates the same signature twice.
