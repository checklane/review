# Checklane AI Review

A GitHub Action that reviews pull requests with your own Anthropic API key, on
any runner. It comments on real defects, never runs the pull request's code and
never blocks a merge. You need no Checklane account.

> Not released yet: there is no tag to pin. It is being tested.

## Set it up

1. Add your key as a repository secret named `ANTHROPIC_API_KEY`
   (Settings → Secrets and variables → Actions).
2. Add this as `.github/workflows/review.yml`:

```yaml
name: AI review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: ai-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    runs-on: ubuntu-latest # or any runner
    steps:
      - uses: checklane/review@main
        timeout-minutes: 15
        with:
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

There is no `actions/checkout` step, on purpose.

You get one comment with at most 5 findings, and a comment on the line of each.
When there is nothing wrong it says "No problems found."

## Options

All optional, in the step's `with:`.

| Input | Default | What it does |
|---|---|---|
| `model` | `sonnet-5.6` | A Claude model, by short name (`opus-5.5`) or full id |
| `effort` | `medium` | `low`, `medium` or `high` |
| `paths` | everything | Reviews only if these changed, and looks at these |
| `ignore` | none more | Files it never comments on, besides lock and generated files |
| `instructions` | none | Extra review instructions, written in place |
| `max-cost` | `1.00` | Most US dollars one review may spend |
| `github-token` | the workflow's | Token that reads the code and posts |

`paths` and `ignore` take one pattern per line:

```yaml
          paths: |
            api/**
          ignore: |
            docs/**
          instructions: |
            Check every change against our design tokens.
```

It also reads `AGENTS.md` and `CLAUDE.md` as they are on the base branch.

## Cost and time

You pay Anthropic for what each review uses, and every push is a new review. To
review only when a pull request is opened or marked ready, remove
`synchronize` from `types`. The comment shows what each review cost, worked out
from Anthropic's list prices. `max-cost` stops a review before it spends more.
A model the action has no price for is held to a number of tokens instead.

The time limit is the step's `timeout-minutes`. A review that is stopped posts
what it had found.

## What it does not review

- Pull requests from forks. GitHub gives their runs no secrets.
- Drafts, until they are marked ready.
- Dependabot's, unless you add the key to Dependabot secrets.
- A pull request with merge conflicts: GitHub starts no run for it.

## Security

**It is not a security gate.** A pull request can try to talk the model into
missing something or saying something wrong.

- The code is read through GitHub's API into memory. Nothing is checked out or
  run.
- The model can list, read and search files and report findings. It has no
  shell and no network, so it cannot reach your key.
- Links, images and mentions in what the model writes are broken before posting.
- It runs on `pull_request` only, and refuses `pull_request_target`.
- The workflow file comes from the pull request's own merge commit. Someone who
  can push to your repository can change `instructions`, `paths`, `ignore`,
  `model` or `max-cost` for their own pull request.
- The code of the pull request is sent to Anthropic, and nowhere else. There is
  no telemetry.

## Checklane Review

For several reviewers, memory, a live page and reviews without your own key, see
[Checklane Review](https://checklane.sh/?utm_source=review-action).

## Develop

`npm ci`, then `npm run typecheck`, `npm run build` and `npm test`. `dist/` is
committed, so build before you commit.
