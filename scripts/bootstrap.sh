#!/bin/zsh
set -eu

project_root="${0:A:h:h}"
mkdir -p "$project_root/data"

if [[ ! -f "$project_root/config/job-search.json" ]]; then
  cp "$project_root/config/job-search.example.json" "$project_root/config/job-search.json"
  print 'Created config/job-search.json. Update it with your search preferences.'
fi

if [[ ! -f "$project_root/profiles/candidate-profile.md" ]]; then
  cp "$project_root/profiles/candidate-profile.example.md" "$project_root/profiles/candidate-profile.md"
  print 'Created profiles/candidate-profile.md. Add only resume evidence you can support.'
fi

print 'Local configuration is ready. These files are ignored by Git.'
