# Spacron roadmap

The current priority is making it easier to try an agent, compare its work and decide what to keep. These are proposed priorities. Release dates and scope depend on testing and community feedback.

## Now

| Goal | What success looks like | Help out |
| --- | --- | --- |
| Verify desktop installs | A tester can install, edit a file and preview a local page without a provider account. | [Test an installer](https://github.com/Samuel00098/spacron/issues/13) |
| Make Threads accessible | Keyboard and screen reader users can identify the target of an action and tell when search returns nothing. | [Row labels](https://github.com/Samuel00098/spacron/issues/15) · [Search feedback](https://github.com/Samuel00098/spacron/issues/17) |
| Explain isolated changes | A new contributor can identify exactly what **Bring in** staged before committing. | [Worktree example](https://github.com/Samuel00098/spacron/issues/16) |

## Next

- **Android pairing.** Document a first connection, how to recognize a successful pairing and how to disconnect. [Help with the quickstart](https://github.com/Samuel00098/spacron/issues/12).
- **Agent Arena.** Test what happens when one agent fails to launch. Preserve access to successful results and make it clear which agent needs attention.
- **Release checks.** Track reproducible failures across operating systems and add regression tests for the failures users encounter most often.

## Suggest a priority

Describe your workflow in [Discussions](https://github.com/Samuel00098/spacron/discussions), including the step that slows you down and the outcome you expected. Use [issues](https://github.com/Samuel00098/spacron/issues) for reproducible bugs and the [changelog](CHANGELOG.md) for shipped changes.
