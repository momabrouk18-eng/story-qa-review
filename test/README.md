# Testing

## Unit tests

```bash
node --test scripts/lib
```

They cover the Jira-to-text conversion, Figma link extraction and summary, the quality score, coverage, the re-run diff, the Gherkin builder, the Jira comment (ADF) and the Slack/Teams payloads.

## End to end without a real Jira

`test/mock-server/server.js` serves the Jira Cloud REST API, the Figma API and a chat webhook with two demo stories (`DEMO-1` with a Figma link, a linked bug and a BA comment; `DEMO-3` without). It logs every request to `requests.log` and keeps posted comments and saved review states in `state.json`.

```bash
node test/mock-server/server.js 8787
```

In n8n (Docker on the same machine):

1. Create a **Jira SW Cloud API** credential with domain `http://host.docker.internal:8787` and any email and token. Select it on every Jira node and on *Get Previous Review* / *Save Review State*.
2. Create a **Header Auth** credential (`X-Figma-Token`, any value) for *Fetch Figma*, and replace `https://api.figma.com` with `http://host.docker.internal:8787/figma` in its URL.
3. In **Config**: `figmaEnabled` true, `chatWebhookUrl` `http://host.docker.internal:8787/slack`, and in the sprint workflow `jql` `project = DEMO`.
4. Run the form with `DEMO-1`, then add a BA reply and run it again to see the re-run diff:

```bash
curl -X POST http://localhost:8787/admin/extra-comment -H "Content-Type: application/json" \
  -d '{"id":"2","author":{"displayName":"Demo BA"},"created":"2026-12-07T12:00:00.000+0000","body":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Failed attempts never expire on their own. The lock message shows a static unlock time."}]}]}}'
```

Only the AI calls leave your machine.
