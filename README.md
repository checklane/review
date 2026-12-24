# Checklane AI Review

A GitHub Action that reviews pull requests with your own API key, on any runner.
It works with Anthropic, OpenAI, Google, xAI, Mistral, DeepSeek, OpenRouter or
your own OpenAI-compatible endpoint. It comments on real defects, never runs the
pull request's code and never blocks a merge. You need no Checklane account.

> Not released yet: there is no tag to pin. It is being tested. **No provider
> has been called for real yet**: each is tested against a stand-in shaped like
> its documented answers.

## Set it up

1. Add your key as a repository secret, such as `ANTHROPIC_API_KEY`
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

## Providers

Set the key of the one you use. With one key, that is all.

| Input | Model used if you set none | A `model` looks like |
|---|---|---|
| `anthropic-api-key` | `sonnet-5.6` | `opus-5.5`, `claude-opus-5-5` |
| `openai-api-key` | `gpt-6.2-sol` | `gpt-6.3-astra` |
| `google-api-key` | `gemini-4-hydrogen` | `gemini-4-neon` |
| `xai-api-key` | `grok-4.7` | `grok-4.3` |
| `mistral-api-key` | `mistral-large-4` | `mistral-small-2603` |
| `deepseek-api-key` | `deepseek-flash` | `deepseek-v4-pro` |
| `openrouter-api-key` | `anthropic/claude-sonnet-5.5` | `maker/model` |

The name of the `model` says whose it is, as in `.checklane/review.yml`. With
keys for several providers, set `model`.

For your own endpoint, give its address and the name it knows the model by. The
key is optional. It must speak chat completions with tool calling.

```yaml
        with:
          endpoint-url: https://llm.example.com/v1
          endpoint-api-key: ${{ secrets.LLM_API_KEY }}
          model: qwen3-coder
```

A key is sent only to its own provider's address, and your endpoint gets only
`endpoint-api-key`.

The model must support tool calling. A review counts only when the model says it
is done, so one that cannot use tools shows as failed, never as "No problems
found".

## Options

All optional, in the step's `with:`.

| Input | Default | What it does |
|---|---|---|
| `model` | see above | Which model reviews |
| `effort` | `medium` where the model takes it | `low`, `medium` or `high` |
| `paths` | everything | Reviews only if these changed, and looks at these |
| `ignore` | none more | Files it never comments on, besides lock and generated files |
| `instructions` | none | Extra review instructions, written in place |
| `max-cost` | `1.00` | Most US dollars one review may spend |
| `github-token` | the workflow's | Token that reads the code and posts |

Not every model takes every `effort` (some take none). Asking for one it does
not take is an error. A model the action does not know gets `effort` only if you
set it.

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

You pay your provider for what each review uses, and every push is a new review.
To review only when a pull request is opened or marked ready, remove
`synchronize` from `types`. The comment shows what each review cost.

**What `max-cost` can promise depends on the model:**

| Model | `max-cost` |
|---|---|
| Listed with a price here (Anthropic, OpenAI, Google, xAI, Mistral, DeepSeek), or on OpenRouter's price list | Stops before a call that would pass it, by list price |
| Another xAI or OpenRouter model | Stops after the call that passes it, by what the provider reports |
| Anything else, and every endpoint of your own | **Does not apply.** The review is held to 400,000 input and 30,000 output tokens |

- The log and the comment say which applies.
- The prices are list prices read on 2026-12-24. Your invoice is what counts.
- xAI does not count a model's reasoning in the output limit, so one call can go
  past `max-cost`.
- DeepSeek is counted at its peak price, and Gemini Flash at its 2027 price, so
  both can show more than you pay.

The time limit is the step's `timeout-minutes`. A review that is stopped posts
what it had found. With providers other than Anthropic and OpenAI, a single
answer that takes over five minutes to start fails the request.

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
  `model`, `endpoint-url` or `max-cost` for their own pull request.
- The code of the pull request is sent to the provider you chose (with
  OpenRouter, to whoever it routes to), and nowhere else. There is no telemetry.

## Checklane Review

For several reviewers, memory, a live page and reviews without your own key, see
[Checklane Review](https://checklane.sh/?utm_source=review-action).

## Develop

`npm ci`, then `npm run typecheck`, `npm run build` and `npm test`. `dist/` is
committed, so build before you commit.
