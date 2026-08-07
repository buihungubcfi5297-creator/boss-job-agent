#!/bin/zsh
set -eu

project_root="${0:A:h:h}"
label="io.github.boss-job-agent.collector"
agent_path="$HOME/Library/LaunchAgents/$label.plist"
template="$project_root/launchd/$label.plist.template"
uid="$(id -u)"
node_bin="$(command -v node || true)"
ego_bin="$(command -v ego-browser || true)"

if [[ -z "$node_bin" || -z "$ego_bin" ]]; then
  print -u2 'Node.js or ego-browser was not found. Open Ego Lite and finish its setup first.'
  exit 1
fi

zsh "$project_root/scripts/bootstrap.sh"
mkdir -p "$HOME/Library/LaunchAgents" "$project_root/data"
sed -e "s|__PROJECT_ROOT__|$project_root|g" -e "s|__NODE_BIN__|$node_bin|g" -e "s|__EGO_BIN_DIR__|${ego_bin:h}|g" "$template" > "$agent_path"
plutil -lint "$agent_path" >/dev/null
launchctl bootout "gui/$uid/$label" 2>/dev/null || true
launchctl bootstrap "gui/$uid" "$agent_path"
print "Installed $label. It runs on weekdays at 07:57, 13:57, and 22:57."
