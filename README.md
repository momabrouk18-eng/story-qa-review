# Story QA Review

Two n8n workflows that do the static testing of a Jira story for you: they score it, find what is missing, ask only what nobody answered yet, and turn it into traced test cases.

- **Story QA Review** (form): enter a story key → answer the open questions → download an Excel of test cases and a Gherkin `.feature` file. The review is posted on the story.
- **Sprint Readiness Report** (scheduled): every Sunday, scores every story of the next sprint and sends one report to Slack or Teams, weakest stories first.

## What it does

| Feature | How |
|---|---|
| **Reads the comment thread** | Answers already given in Jira comments become requirements (`C*`) with author and date. The AI never re-asks them. |
| **Story quality score** | 0–100 on five criteria (clear AC, testability, boundaries, errors and edge cases, roles and config), each with the reason. The total is computed in code, not by the model. |
| **Asks only what is open** | A second form page shows the open questions. Your answers become requirements (`A*`); empty ones are posted to Jira as open questions. |
| **Traceability** | Every test case lists the ids it verifies. Cases that depend on an unanswered question are marked **Blocked By Qn**. |
| **Coverage check + gap fill** | Code checks the ids and computes coverage. If any requirement has no test case, a second AI pass writes cases only for the gaps. |
| **Re-run with diff** | The review state is saved on the story itself (a Jira issue property, no database). The next run keeps TC ids stable and marks each case New / Updated / Unchanged / Removed, and lists the questions resolved since. |
| **Design review from Figma** | Figma links in the story or comments are read through the Figma API. Frames and texts are compared with the AC (missing states, mismatches, copy). |
| **Regression from linked bugs** | Each linked Bug becomes a regression test case. |
| **Gherkin / BDD** | A `.feature` file with one scenario per test case, tagged `@TC-001 @R3 @Q2`, ready for Cucumber or Playwright-BDD. |
| **Slack / Teams** | A summary after each review and the weekly readiness report. |
| **Strict JSON** | Every AI step has a JSON schema and 3 retries. |

## Flow

```
Story QA Review
Form (story key) → Jira story + comments + previous review → Figma (optional)
  → AI: requirements · clarifications · open questions · design findings · score · regressions
  → Form: you answer what you know
  → AI: atomic test cases + Gherkin, reusing previous ids
  → coverage check → AI fills gaps (once)
  → save state on the story · Jira comment · Slack/Teams · Excel + .feature download

Sprint Readiness Report
Schedule / Run now → JQL → for each story: same analysis → score
  → (optional) Jira comment per story → one report to Slack/Teams
```

## Setup

Needs Docker, a Jira Cloud site with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) (the plain kind, not "with scopes"), and a free [Gemini API key](https://aistudio.google.com/apikey).

```bash
docker compose up -d
```

1. Open http://localhost:5678 and create the local owner account.
2. **Import from file** both files in `workflow/`.
3. Credentials:
   - **Jira SW Cloud API** (email, API token, `https://your-site.atlassian.net`): select it on every Jira node and on *Get Previous Review* / *Save Review State*.
   - **Google Gemini (PaLM) API**: select it on *AI Model (Gemini)*.
   - Optional **Header Auth** for Figma (name `X-Figma-Token`, value a Figma personal access token): select it on *Fetch Figma* and set `figmaEnabled` to true.
4. Optional: put a Slack incoming-webhook URL or a Teams Workflows webhook URL in **Config → chatWebhookUrl** and set `chatType` to `slack` or `teams`.
5. Activate the workflows. Share the **Story Form** production URL with your team.

No Jira data to try it on? Create the story in [`samples/demo-story.md`](samples/demo-story.md) in a free Jira site.

## Settings (Config node)

| Field | Review | Sprint | Meaning |
|---|---|---|---|
| `maxQuestions` | 12 | 8 | Most questions the AI may ask |
| `figmaEnabled` | false | false | Read Figma links (needs the Figma credential) |
| `postJiraComment` | true | false | Post the review on the story |
| `saveReviewState` | true | – | Save state on the story for the next run's diff |
| `chatWebhookUrl` / `chatType` | empty / slack | empty / slack | Slack or Teams notifications |
| `jql` | – | next sprint's stories | Which stories the weekly report scores |
| `pauseSeconds` | – | 10 | Pause between stories, to stay under the AI provider's rate limit |

## Rate limits

The Gemini free tier allows only a few requests per minute and per day. Each review makes 2–3 AI calls; the sprint report makes one per story. AI steps retry 4 times, 5 seconds apart, and the sprint report pauses between stories. If a story's AI step still fails, the report lists it as skipped with the reason and goes on with the rest. For a large sprint, raise `pauseSeconds` or use a paid key.

## Switching the model

Gemini Flash (free tier) is the default. To use Claude, give the *AI Model (Claude, optional)* node an Anthropic credential and connect it to the AI chains in place of Gemini. Any n8n chat model node works. To build with another Gemini model: `GEMINI_MODEL=models/<name> node scripts/build-workflow.js`.

## Excel columns

`TC ID` · `Title` · `Requirement / Question` · `Preconditions` · `Steps` · `Test Data` · `Expected Result` · `Priority` · `Type` · `Blocked By` · `Change` · `Change Note` · `Status`

## Project layout

```
workflow/                   the two workflows to import (generated)
prompts/                    the three prompts, as plain markdown
scripts/lib/story.js        Jira-to-text, Figma, score, coverage, diff, Gherkin, comment and chat logic
scripts/lib/story.test.js   unit tests: node --test scripts/lib
test/mock-server/           mock Jira, Figma and Slack for end-to-end runs (see test/README.md)
scripts/build-workflow.js   builds the workflows from prompts + lib
samples/demo-story.md       a story to try it on
```

Change a prompt or the logic, run `node --test scripts/lib && node scripts/build-workflow.js`, and import again.

## Privacy

The story, its comments and the Figma texts are sent to the AI provider you connect. The Gemini free tier may use that data to improve Google's models, so check your company's policy first, and use a paid tier (or another provider) for confidential projects.

## License

MIT
