#!/usr/bin/env bash
set -euo pipefail
root="$RUNNER_TEMP/cfdiag"
export CF_DIAG_ROOT="$root"
project="$root/project"
mkdir -p "$project" "$root/data/User" "$root/extensions"
printf '{"security.workspace.trust.enabled":false,"window.restoreWindows":"none","telemetry.telemetryLevel":"off","workbench.startupEditor":"none","workbench.colorTheme":"Dark Modern","editor.fontSize":18,"diffEditor.renderSideBySide":false,"editor.minimap.enabled":false,"workbench.activityBar.location":"hidden","workbench.statusBar.visible":false,"window.menuBarVisibility":"hidden"}\n' >"$root/data/User/settings.json"
cat >"$project/a.ts" <<'EOF'
export const start = 1;
export const mode = "system";

export const count = 20;

export const done = true;
EOF
cat >"$project/b.ts" <<'EOF'
export const enabled = true;
export const command = "Ctrl+F";

export const done = true;
EOF
git -C "$project" init -q
git -C "$project" add .
git -C "$project" -c user.name="Desktop Test" -c user.email=desktop@example.invalid commit -qm base
sed -i 's/"system"/"dark"/;s/count = 20/count = 50/' "$project/a.ts"
sed -i 's/Ctrl+F/Ctrl+Shift+F/' "$project/b.ts"
"$root/code/bin/code" --wait --no-sandbox --disable-gpu --disable-dev-shm-usage --skip-welcome --skip-release-notes --remote-debugging-port=9222 --user-data-dir="$root/data" --extensions-dir="$root/extensions" --extensionDevelopmentPath="$root/packaged/extension" --extensionTestsPath="$PWD/test/record-demo-host.cjs" "$project" >"$root/electron.log" 2>&1 &
vs=$!
trap 'kill "$vs" 2>/dev/null || true' EXIT
set +e
timeout 75 node test/record-demo-click.cjs
click_status=$?
wait "$vs"
vs_status=$?
set -e
cat "$root/report.txt"
test "$click_status" = 0 && test "$vs_status" = 0