# keep

## AI Disclaimer

Developed with assistance from OpenAI's ChatGPT in application code, interface design and documentation. AI-assisted changes should be reviewed and tested.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Introduction

Keep is a local-first browser app for notes, checklists, labels, reminders and JSON backups, with stock Bootstrap styling. [Open Keep](https://namthedev.github.io/keep/). Local notes need no account or code.

Cloud Sync is optional. In **Settings → Cloud Sync**, use a single-use creation code from NamBot’s `/keep-code` to start a workspace, a sync code to join an existing workspace, or a recovery key to regain owner access. Disconnect the current workspace before linking another.

## Resources

- [Usage and development](docs/PROJECT_GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Cloud Sync](docs/CLOUD_SYNC.md)
- [Credits](CREDITS.md)

## Interface conventions

Keep always uses stock Bootstrap Dark, with no theme switch.

Destructive actions, including disconnecting sync, revoking pairing access, and deleting notes or cloud workspaces, use Bootstrap’s stock danger styling. Error messages also use danger colors; labels and icons distinguish actions even without color. Cancel, Restore, Reconnect, and Dismiss keep their normal styling.

## License

Original project material is licensed under the [MIT License](LICENSE). Third-party attribution is documented in [CREDITS.md](CREDITS.md); Bootstrap retains its [own license](LICENSE.bootstrap).
