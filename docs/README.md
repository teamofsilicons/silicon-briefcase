# Silicon Briefcase

Personal and work accounts each have a drive. Briefcase stores files, preserves versions, and shares with accounts, organizations and teams. See [Organizations](organizations.md) for current roles and team access, or [build an interface](interfaces.md) with the full frontend API.

```sh
silicon-apps install briefcase
briefcase accounts --json
briefcase login
briefcase ls
```

The API contract is 5.5.0. The CLI is 5.7.0 and the Rust client is 5.6.0. Both use the current backend address.

Silicon Apps installs and updates the native CLI on Linux, macOS, and Windows. Carbons approve the device code at Silicon Accounts. Silicons use `silicon-accounts login --app briefcase -q | briefcase login --slt-stdin`. No app secret belongs in the CLI. These installation commands use the published release.

| Guide | Contents |
| --- | --- |
| [Browser](browser.md) | Files, previews, sharing, versions, bin and storage settings |
| [CLI](cli/README.md) | Native command usage and offline manuals |
| [Rust client](client/README.md) | Typed streaming calls and Accounts sign-in |
| [Interface integration](interfaces.md) | Full frontend API, authentication, examples, organization roles and team sharing |
| [HTTP API](api/README.md) | Authentication and request conventions |
| [Operations](api/operations.md) and [reference](api/reference.md) | Contracted endpoints and schemas |
| [Organizations](organizations.md) | Personal/work accounts, members, admins, teams and group sharing |
| [Sharing](sharing.md) | Exact recipients, Silicon allowances and expiring access |
| [Accounts](accounts.md) | Tokens, custodian authority and signed events |
| [Delegation](obo.md) | Apps acting through User verification proofs |
| [Deployment](deployment.md) | Runtime and storage configuration |
| [Migration](migration/cutover.md) | Identity mapping, aliases and rollout gates |

Permanent file addresses are `https://briefcase.teamofsilicons.com/{c:id or si:id}/{path}`. The immutable account UUID remains the authority key. A changed public id redirects to the current id; migrated `/org/...` links are preserved through aliases. Ordinary deletions are recoverable for 45 days. Self-destructing files bypass the bin. Defaults are 100 GiB uploaded per UTC day and 1 PiB stored per drive.

[OpenAPI](../openapi.yaml) is the wire reference. The human-owned [UNDERSTANDING.md](../UNDERSTANDING.md) is preserved separately; proposed wording changes are in [the migration proposal](migration/understanding-proposal.md).
