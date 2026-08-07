# BOSS Job Agent

An unofficial, privacy-first AI agent template for scheduled BOSS Zhipin job collection and evidence-based job matching.

> This is a personal automation template, not an auto-application tool. It does not include cookies, passwords, resumes, or real job data. Use only your own account and comply with the platform's terms.

## Why It Exists

Job search is repetitive, but the decision should remain explainable. This project separates browser collection from recommendation:

1. A local macOS scheduler runs the collector through Ego Lite.
2. The collector writes structured job evidence to a local JSON file.
3. An AI workflow reads that evidence, applies a candidate profile and scoring rubric, then returns a shortlist with risks and communication advice.

Salary, city, company filters, hard exclusions, recommendation history, and authentication outcomes are explicit local state rather than opaque model assumptions.

## Features

- Scheduled collection with macOS LaunchAgent and Ego Lite.
- Configurable keywords and platform filter codes.
- Deduplication, local recommendation history, and detail caching.
- Hard exclusions for roles outside the candidate's target.
- Authentication diagnostics that distinguish verified logout (`login_required`) from page, network, or bridge failures (`auth_check_failed`).
- A two-stage workflow: browser interaction stays local; recommendation reads saved evidence only.

## Quick Start

Prerequisites: macOS, Node.js 20+, and Ego Lite with the `ego-browser` command available.

```bash
git clone https://github.com/buihungubcfi5297-creator/boss-job-agent.git
cd boss-job-agent
zsh scripts/bootstrap.sh
npm run check
```

Edit these local-only files before collecting:

- `config/job-search.json`: keywords, city code, salary, company size, and financing filters.
- `profiles/candidate-profile.md`: supported experience and exclusions.

Install the weekday collector after logging in to BOSS with Ego Lite:

```bash
zsh scripts/install-collector.sh
```

The default schedule is weekdays at 07:57, 13:57, and 22:57. The result file is `data/collector-result.json`; it is ignored by Git.

## Recommendation Workflow

Use `docs/scoring.md` with your local candidate profile to evaluate only `daily.newJobs` from the collector result. Recommend only roles supported by job evidence; do not invent candidate experience.

If a collection returns `login_required`, complete the login in Ego Lite. If it returns `auth_check_failed`, keep Ego Lite open, verify the BOSS page and network, then retry later. The latter does not prove that the cookie has expired.

## Repository Layout

```text
src/        Browser adapter, collector, and optional CDP fallback
config/     Public search configuration example
profiles/   Anonymous candidate profile template
docs/       Architecture and scoring rubric
launchd/    macOS scheduler template
data/       Local runtime state, ignored by Git
```

## Interview Summary

This project demonstrates an AI Agent architecture rather than a simple scraper: it separates collection and decision layers, converts web pages into structured evidence, applies configurable guardrails, maintains local deduplication state, and handles authentication failures without assuming every connectivity error is a logged-out session.

## License

MIT. See [LICENSE](LICENSE).
