# Architecture

```text
Ego Lite + user's login state
          |
          v
Local scheduled collector
          |
          v
data/collector-result.json (ignored by Git)
          |
          v
AI recommendation workflow
          |
          v
Evidence-based shortlist + local recommendation history
```

The collector and the decision layer are intentionally separated. The collector handles browser interaction and writes local evidence. The recommendation layer reads only that saved evidence, applies the candidate profile and rubric, and records only the final recommendations.

Authentication outcomes are distinct: `login_required` means the service explicitly rejected the session; `auth_check_failed` means the page, network, or browser bridge could not be verified and should be retried without assuming the cookie was lost.
