# Spacron verification build plan

## First release

Record a broken interaction in a local development app, reproduce the failure, send one concise report to one selected coding agent, and verify the fix on the same app. A user can also fix the code themselves and replay without starting an agent.

## Usage limits

| Action | Default model usage |
| --- | --- |
| Leave the feature idle, record, replay, compare results or view evidence | Zero model calls |
| Run an unrelated agent task | Zero extra prompt content or tools |
| Send a bug | One explicit dispatch to one supported provider |
| Fail a check, time out or receive a duplicate completion event | Zero follow-up messages |

Generate the report locally from a template. Include the route without query parameters, short action labels, observed failure and expected result. Limit the feature's text to 1,200 characters, roughly 300 tokens for typical English. Show the editable outgoing report and character count. Require shortening oversized reports without silently cutting the expected result. Never attach recordings, screenshots, page HTML, logs or traces by default.

This limit applies only to the report. The existing shared chat sender creates a new chat and may append project instructions. Show that overhead separately where measurable. Provider instructions, code reads, tool results, reasoning and responses also consume usage. One dispatch can result in multiple model calls. Do not promise a total token cap. Keep usage estimates separate from actual provider counts and show unknown when unavailable.

## Implementation order

1. **Prove local replay first.** Add Record Bug to Browser Tools in PreviewPanel. Use BrowserManager and a narrow Electron preload bridge for the selected tab. Start with one localhost origin, one tab, clicks, scrolls and a visible-text or URL-path assertion. Use stable accessible selectors. Stop on ambiguous targets, unsupported input, navigation outside scope or a timeout. Exclude form values, credentials and network bodies. Keep recordings in memory and provide Discard.
2. **Capture the baseline.** Let the user review steps, specify the expected outcome and reset the test data. Replay once on an approved disposable test environment. Distinguish an unmet assertion from an interrupted run. Require a reproducible failure before offering automatic verification. Save optional before and after screenshots locally for review. Never replay actions with unknown side effects automatically.
3. **Connect one agent.** Use the existing shared chat flow in shared-agent-send.ts. Preserve the returned pane ID and correlate it with the specific turn, project and checkout. Prevent double sends. Treat page text as untrusted data. Show the user which project and provider will receive the report. Do not add instructions to other agents.
4. **Verify once.** Offer opt-in replay after the matching successful turn on a resettable test fixture. Confirm the preview serves the changed checkout and wait for the new build. If identity, readiness or reset is uncertain, offer manual replay. Ignore unrelated or duplicate events. Never trigger another fix automatically.
5. **Show proof.** Link a local report from Inbox and worktree review with expected and actual results, before and after evidence, revision and working-tree fingerprint. Mark changed code as stale. Offer Replay, Discard and an explicit Send Follow-up. Defer video until storage limits and deletion controls are in place.

## Release checks

- Run a fixture where clicking Checkout should reveal Order summary. Confirm failure before the fix and success after it. A missing button, stale build or unrelated agent completion must never produce a pass.
- Spy on provider calls and outgoing payloads. Compare identical ordinary tasks with the feature enabled and disabled. Require identical prompt content, zero new requests and no background summarization.
- Exercise double clicks, failed sends, duplicate completion, timeouts and app restart. Confirm at most one dispatch per explicit send and no surprise replay.
- Seed credentials and long page text. Confirm they never enter the default report. Test oversized and multilingual reports, project instruction overhead and absent usage data.
- Compare representative fixes with and without recording. Report input and output tokens separately where available, including agent tool loops. Investigate increases before enabling broader automation.

## Later releases

| Order | Deliverable | Usage control |
| --- | --- | --- |
| 2 | Cost dashboard and conflict alerts | Extend usageStats and the shared worktree poller. Compare file paths locally. |
| 3 | Time Machine and project map | Store local snapshots and incremental dependency indexes. Generate explanations only on request. |
| 4 | Automated testing and Agent Arena | Replay saved tests locally. Require explicit selection of paid exploratory runs and each competing agent. |
| 5 | Deployment Center and marketplace | Use provider APIs and package manifests. Keep model assistance optional and production actions explicit. |
