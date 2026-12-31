# Worktree Git Status

An Orca sidebar panel for working in several worktrees and chats at once. It shows the worktree of the chat you are in the way GitHub shows a pull request, and lets you act on it without leaving Orca.

![The panel following a chat: its pull request with the merge box, checks, reviewers and the other open PRs of its worktrees](images/panel.png)

*Sample data from the panel's `demo` check scenario (`src/panel.check.ts`).*

## What it shows

A switch at the top chooses what the panel lists.

* **This chat** (the default) lists the worktrees the focused chat works in, and the PRs stacked on or under them. That is the worktree the chat runs in, plus every worktree whose folder path the chat or its agent named. The worktree the chat named last shows first, unless the chat runs in a worktree with an open PR. When a workspace holds several chats, a **Following** line names the chat the list follows: the chat tab in front. Click another chat's tab and the list switches to it within about a second. A plain terminal, editor or browser tab leaves the list where it is. Press the chat's name to pick one, or all of them; a pick by hand is pinned until you press **Unpin**.

  Orca's plugin API does not say which tab is in front, and sends no event when you click between tabs of one workspace. The worker reads it from the tab layout Orca saves (see [Access it asks for](#access-it-asks-for)). That file is Orca's own and may change. When the worker cannot read it, the line says "follows the chat you message", and the panel follows the chat that starts a new turn (from done, waiting or needs-you to working) instead. In that mode, tick **Don't follow** for a loop that wakes up on its own, such as a PR reviewer, and the panel passes it over.
* **All pull requests** lists every worktree, with a project filter (the chat's project, any other, or All projects).

A worktree switcher moves between the listed worktrees, and "Back to this chat's" returns.

**How a chat is matched to worktrees.** The plugin asks Orca's own session search index which sessions name each worktree's folder path, and keeps the exact matches (`/repo/app` does not match `/repo/app-fix`). The index covers every agent Orca supports, holds only what you and the agent wrote (not tool output), and stays on this machine. A PR is stacked when it merges into another listed PR's branch in the same repository; PRs that only share a base such as `main` are not linked.

**Pull requests** lists the open PRs of the project's worktrees, each with its state at a glance, and filters them: Ready to merge, Approved, Changes requested, Review required, Conflicts, Checks failing, Behind base and Draft. Press one to open its page. When the chat is not in a worktree, the list starts open and the first PR opens.

The worktree's page is laid out like its GitHub pull request:

* **Header.** Title and number, Open / Draft / Merged / Closed, "author wants to merge N commits into base from head", the line totals, a strip of what it waits on (review required, checks 7/8, conflicts, behind, unresolved threads, ready to merge), reviewers with where each stands, labels and assignees.
* **Conversation.** Laid out like GitHub's Conversation tab: the description, then reviews and comments oldest first, each shown open under a header that says who did what and when. A review nests what it wrote on a rail under it: its comment, the conversations it started on the code, and its replies, each under the conversation it answers. Resolved conversations start closed. The merge box and a comment box come last. Code blocks, `<details>` sections and the code a conversation was left on start collapsed, so long bot reviews read as their findings first.
  * In a conversation: **Reply**, **Resolve conversation** or **Unresolve**.
  * In the merge box: **Merge pull request** (confirms first, names the merge method, and says when review is not done), **Ready for review** for a draft, **Update branch** and **Enable / Disable auto-merge** (each confirms first).
  * **Comment** on the pull request.
* **Commits.** The PR's commits; each opens to its message, file summary and diff. Below them, a commit graph of the branch next to its base.
* **Checks.** How many passed, then the checks grouped as Failing, Running, Passed and Skipped; press one to open its log. **Re-run failed checks** re-runs the failed jobs of GitHub Actions runs.
* **Files.** The files the PR changes against its base, with `+N −M` and GitHub's green and red bar; each opens to its diff.
* **Local** (what Orca adds). The chats working in the worktree (working, needs you, done; press one to go to its terminal), then uncommitted changes: conflicted, staged, unstaged and untracked files, each opening to its diff with **Stage**, **Unstage**, **Mark resolved** and **Discard** (which confirms first), then **Commit** and **Push** (which confirms and never force-pushes).

Without a pull request the page shows Local and Commits. Every count is on its tab, and each worktree remembers its tab. A status bar item shows the focused worktree's branch and change count.

## How it stays current

* The worker watches each worktree's files and its `.git` folder and re-reads `git status` a quarter second after changes stop. `git status` runs with `GIT_OPTIONAL_LOCKS=0`, so its own runs never wake the watcher.
* An agent changing state re-reads its worktree's chats and status.
* The pull request on screen is re-read about once a minute, and at once after a commit, push or branch switch. Pull requests nobody has looked at for 10 minutes stop being polled, to spare GitHub's rate limit.
* A slow poll every 30 seconds covers any event the watchers miss.

## Requirements

* Orca 1.4.300 or later, on the desktop app.
* `git` on the machine that runs Orca.
* For the merge box and its actions, the GitHub CLI signed in: `gh auth login`.
* Tools are found on your login shell's PATH, so anything your terminal runs, the plugin runs.
* Only worktrees on this machine are shown. Worktrees on SSH hosts are skipped, because the worker reads files on the machine that runs Orca.

## Access it asks for

| Access | Why |
| --- | --- |
| Runs its own Node.js worker (`trusted-worker`) | To run `git` and `gh`, watch worktree files, and call Orca's CLI for the side-by-side diff tab and its session search (`orca search`). A sandboxed panel can do none of these. |
| `workspace:read` | To list your projects and worktrees and follow which chat is focused. |
| Reads Orca's saved tab layout, read-only | To tell which chat tab is in front. The worker opens the active profile's `profile-state.db` under Orca's data folder (`ORCA_USER_DATA_PATH`) read-only, and reads only the parts that name the tab in front: the active worktree, its tab groups and its tab list. It never writes to it. |
| `workspace:write` | To open a worktree or a file, and focus an agent's terminal, when you press one. |
| `agent:read` | To show each chat's state, refresh a worktree when its agent finishes, and find the session of the focused chat. |

It sends nothing anywhere except what `git` and `gh` do on your behalf, and it collects no data.

## Develop

```sh
orca plugin validate .
orca plugin test .                 # Node tests in src/*.test.ts(x); git tests use real temporary repositories
npx -p typescript@5 tsc -p .       # type-check against the typings in .orca/types
orca plugin check .                # render the panel in each src/panel.check.ts scenario
orca plugin dev watch .            # load this folder into Orca; Ctrl-C unloads it
```

### Layout

| Path | What it does |
| --- | --- |
| `src/worker.ts` | The worker's entry: panel request handlers, the palette command and Orca events. |
| `src/tracker.ts` | Tracks worktrees: file watchers, git status, chats, the pull request cache and the status bar. |
| `src/services.ts` | Every call outside the worker (git, GitHub, Orca's CLI) behind one interface, so tests can stand in for GitHub. |
| `src/exec.ts` | Runs a tool on the login shell's PATH. |
| `src/git.ts` | Reads and changes the repository with `git`, and parses what it prints. |
| `src/pr.ts` | Reads the pull request, its threads and the repository's merge methods with `gh`. |
| `src/sessions.ts` | Finds the worktrees a chat names, through Orca's session search, with a short cache. |
| `src/active-tab.ts` | Tells which chat tab is in front, from Orca's saved tab layout, polled while the plugin runs. |
| `src/model.ts` | Shared types and pure logic: merge-box rows, ordering, project grouping, matching Orca's ids. |
| `src/protocol.ts` | The typed requests and posts between the panel and the worker. |
| `src/panel.tsx` | The panel's entry; composes the sections in `src/panel/`. |
| `src/panel/` | `state.ts` (atoms), `actions.ts` (requests and their effects), `format.ts` (labels), `page.tsx` (header and tabs), and one file per tab or section. |

## Publish to Orca's plugin directory

Orca lists community plugins automatically from GitHub. Its official catalog, [stablyai/orca-plugins](https://github.com/stablyai/orca-plugins), holds only plugins Stably maintains, and its CONTRIBUTING says pull requests adding third-party plugins there are closed.

1. Push this folder to its own **public** GitHub repository. The repository owner becomes the plugin's publisher (`<owner>.worktree-git-status`). The id must not start with `orca-`.
2. Check before tagging: `orca plugin validate .`, `orca plugin test .`, and `orca plugin inspect .` to see the access it asks for.
3. Set `version` in `orca-plugin.json`, commit, then tag and push: `git tag -a v0.1.0 -m v0.1.0 && git push origin main v0.1.0`.
4. Add the topic: `gh repo edit <owner>/<repo> --add-topic orca-plugin`.
5. Check the listing at `https://www.onorca.dev/plugins/<owner>/<repo>`. Community plugins are checked by CI, not reviewed by a person.

Each release after that bumps `version` and pushes a new `vX.Y.Z` tag; the directory refuses a moved tag. The [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md) applies: free to use, no impersonation, readable source, no tracking.

Recommended before listing: a cover image (16:10, at least 800×500) and screenshots (at least 1280×800) that show the real panel.

## Propose it to Orca itself

To ask for this in Orca, follow [Orca's contributing guide](https://github.com/stablyai/orca/blob/main/.github/CONTRIBUTING.md):

1. Open a **Feature request** issue first (`[Feature]: ...`). Outside contributors' pull requests without a linked issue are ignored.
2. A pull request to `stablyai/orca` uses a branch such as `feat/worktree-pr-panel`, passes `pnpm check:changed`, and fills in every section of the PR template: ELI5, problem, what changed, why, linked issue, before and after screenshots, testing, performance, risk and AI disclosure.
3. Orca's own code must work for SSH worktrees and on macOS, Linux and Windows. This plugin skips SSH worktrees, so a core version needs that first.
4. Maintainers often re-implement an outside idea in a fresh PR and credit the author.
