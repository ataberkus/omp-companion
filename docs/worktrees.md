# Worktree setup and pull requests

## Prepare a project

Pick a Git project with a commit under **New session**. Select **Isolated git worktree**, then **Worktree setup**. Configure the command, ignored files and port range. **Review and save** shows what the companion will run. Approval applies to future worktrees for this project on this computer. It lives in the companion's database. The project folder and existing sessions keep their current settings.

A repository can suggest settings in `.omp-worktree.json` in the chosen folder. For example, a project with an ignored `.env` and a package lock could suggest the following.

```json
{
  "command": "npm ci",
  "files": [".env"],
  "portStart": 3100,
  "portEnd": 3199,
  "ports": 2
}
```

A suggestion stays inactive until you approve it in the panel. Later edits to the suggestion do not change your saved recipe. Review scripts and dependencies before approving a command. They run under your account and can read the copied files. Avoid putting credentials directly in the setup command or printing them in setup output.

- **Command** runs in the new worktree through the computer's shell, after the selected files have been copied. An empty command skips this step. Commands have a ten-minute time limit.
- **Ignored files** are project-relative paths, one per line, using forward slashes. Each must be an ordinary ignored, untracked file. Symlinks, parent-directory paths and overwriting a different existing file are refused.
- **Ports** specify a consecutive range for each worktree. The first worktree in the example gets 3100–3101 and the next gets 3102–3103, if available. The allocator skips ranges held by other worktrees and the configured companion port. It does not reserve sockets against other programs. Removing the worktree releases the range. Set all three fields to zero to disable allocation.

The setup command and separate session host inherit `PORT`, `OMP_PORT_START` and `OMP_PORT_END`. `PORT` equals the first port. Keep session hosts enabled for agent tools to inherit the range. Folder copies and ordinary sessions do not run a Git worktree recipe.

## If setup stops

The first message waits until setup succeeds. Check the session banner for allocated ports and open **Setup details** for command output. The companion keeps the last 65,536 characters of output. **Retry setup** reruns the saved recipe in this worktree. Make the command safe to repeat. **Continue anyway** skips the remaining setup and releases the waiting message. A setup interrupted by restart requires your choice before work resumes.

**Finish worktree** excludes the selected private paths from its own commit even when the ignore rules have changed. It refuses to publish if one is tracked, staged or present in the branch's new commit history. Review the diff before publishing. Copies under different names, secrets embedded in another file and commits made outside this workflow need your own review.

## Open a pull request

Install [GitHub CLI](https://cli.github.com/) on the companion computer, make `gh` available on its PATH and run `gh auth login`. Check access with `gh auth status`. Use a GitHub.com HTTPS or SSH remote. The panel prefers `origin` and uses the project folder's checked-out branch as the base.

1. Open the session's **⋯ → Finish worktree**. The GitHub section checks for an existing open pull request from the session branch.
2. If none exists, enter a title and description. Check the remote, repository, base branch and worktree revision in the confirmation. A changed target requires a new preview before publication. Select **Commit worktree changes first** to include uncommitted changes. Otherwise only existing commits are pushed.
3. Select **Create pull request** and review the branch, remote and target before confirming **Push and open PR**. If the connection stops before the result appears, refresh the status on GitHub before trying again.
4. Return to **Review checks** in the session or **Refresh PR** in the dialog to see check results and the review decision. **Send failed CI logs** sends failed GitHub Actions logs to the session. **Send PR comments** includes discussion, reviews and up to 100 inline comments. These actions send the last 90,000 characters of the requested feedback to your selected engine. Consider sensitive output before sending.

Opening or refreshing a pull request never merges it. Review and merge separately when ready.

[Back to the README](../README.md)

Once an isolated worktree or folder copy is successfully removed, the companion releases its local file versions. A pending Windows removal keeps those versions until removal succeeds. Other sessions, including a comparison result you keep, retain their versions.
