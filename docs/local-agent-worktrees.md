# Local agent worktrees

Choose **Main repo** to work directly in the open project's checkout. Choose
**Isolated worktree** to give an agent its own checkout and branch, starting at
that project's current HEAD. Uncommitted edits in the main checkout are not
copied into a new isolated checkout. If isolation fails, the launch stops with an
error rather than changing placement.

## Review and test before publishing

1. Open **Fleet**, select the isolated agent, and review its changes.
2. Use **Bring in** to apply its outstanding changes to the main checkout and
   stage them in Source Control. The app saves uncommitted agent edits on the
   agent's local branch first. Your main checkout's HEAD does not change, and
   running agents keep their worktree; closed, fully brought-in checkouts can be cleaned up automatically.
3. Run your project's normal development server or tests from the main checkout.
   Further turns and other agents can be brought in before making a main-branch
   commit. Bring in does not leave an unfinished Git merge.
4. Commit the tested changes in Source Control when ready. Push only when you
   want to publish them.

**Merge** is a separate option that merges the agent branch into the main
checkout's currently checked-out branch and creates a local merge commit. It
also requires no push or remote repository. If changes have already been brought
in, commit or resolve the pending main-checkout changes before using Merge.
The worktree's displayed base branch records where it started; it does not
switch the main checkout back to that branch.

If your own unstaged edits overlap the agent's changes, Bring in stops and keeps
both copies. Conflicting staged changes are surfaced in Source Control for
resolution. Failed snapshots or failed cleanup verification keep the worktree.

Worktrees share Git history, but each has separate files and an index. Install
project dependencies in an isolated checkout if the agent needs to run tests
there. To test the combined result, run from the main checkout after Bring in.

## File-only example: what Bring in stages

This small walkthrough uses a disposable Git repository so you can see the
difference between a change inside an isolated worktree and what **Bring in**
stages in the main checkout. No paid agent account is needed.

### 1. Create a disposable repository with one committed file

Run these commands in a temporary folder outside any real project:

```sh
mkdir demo-repo
cd demo-repo
git init -b main
git config user.name "Demo User"
git config user.email "demo@example.com"
printf "line 1\n" > notes.txt
git add notes.txt
git commit -m "Add notes.txt"
```

### 2. Make a one-line change in an isolated worktree

In Spacron, open `demo-repo`, launch an agent with **Isolated worktree**, and
have it append a second line to `notes.txt` *(app UI flow — not run in a live
GUI session during doc verification)*.

To reproduce the exact Git state from the terminal without an agent, create a
sibling worktree and edit `notes.txt` there:

```sh
git worktree add -b agent/demo ../demo-agent-worktree
printf "line 2 from agent\n" >> ../demo-agent-worktree/notes.txt
```

### 3. Compare the worktree diff with the main checkout before Bring in

Check the isolated worktree first:

```sh
git -C ../demo-agent-worktree status -s
git -C ../demo-agent-worktree diff
```

Output:

```text
 M notes.txt
diff --git a/notes.txt b/notes.txt
index 89b24ec..23d4e16 100644
--- a/notes.txt
+++ b/notes.txt
@@ -1 +1,2 @@
 line 1
+line 2 from agent
```

Now check the main checkout (`demo-repo`):

```sh
git status
git diff --cached
```

`git status` reports `nothing to commit, working tree clean`, and
`git diff --cached` prints nothing. The edit exists only in the isolated
worktree.

### 4. Bring in the change and inspect the staged diff

In Spacron, open **Fleet**, select the isolated agent, and choose **Bring in**
*(app UI flow — not run in a live GUI session during doc verification)*.
Spacron commits any uncommitted edit on the agent's local branch and stages the
branch diff into the main checkout without moving `main`'s `HEAD`.

From the terminal, the equivalent state is:

```sh
git -C ../demo-agent-worktree add notes.txt
git -C ../demo-agent-worktree commit -m "Add second line"
git merge --squash agent/demo
```

Now inspect the main checkout again:

```sh
git status
git diff --cached
git log -n 1 --oneline
```

Output:

```text
On branch main
Changes to be committed:
  (use "git restore --staged <file>..." to unstage)
	modified:   notes.txt

diff --git a/notes.txt b/notes.txt
index 89b24ec..23d4e16 100644
--- a/notes.txt
+++ b/notes.txt
@@ -1 +1,2 @@
 line 1
+line 2 from agent
```

- **`git status`** lists `notes.txt` under **Changes to be committed** (staged
  in the main checkout's index, ready for review and testing).
- **`git diff --cached`** shows the exact staged diff that **Bring in** applied.
- **`git log -n 1 --oneline`** still points to `Add notes.txt` — `main`'s
  `HEAD` has not moved and no unfinished merge is left behind.

### 5. Clean up the disposable worktree safely

Remove the clean worktree with Git (Git refuses if the worktree has uncommitted
edits or is locked):

```sh
git worktree remove ../demo-agent-worktree
```

When you are finished with the example, close your terminal in `demo-repo` and
delete the disposable folder using your file manager.

*(Verification note: all Git commands and outputs above were verified locally on
Windows; the Spacron GUI clicks for **Isolated worktree** and **Fleet → Bring
in** were cross-checked against this guide and not clicked through in a live app
window.)*

## Disk space and cleanup

Git shares history between worktrees; it does not delete a checkout when you
commit. Each worktree still uses disk space for its files and installed dependencies.
Spacron stores these under `.spacron/worktrees/`, excluded from Git tracking.

After Bring in, Merge, or a Source Control commit, Spacron checks stopped agents
from both the picker and fleet. It removes checkouts with no outstanding changes,
and retries every five minutes while the project is loaded. Active agent terminals
keep their working directories: close the agent when you are finished with it.
Automatic cleanup does not bring in new, unreviewed changes. Git refuses dirty or
locked checkouts, and failed removals remain tracked for retry.

Removing a checkout also removes its ignored dependency/build files. Recovery
branches remain until Git confirms they are merged; refs are small and share the
repository's objects. Bring in followed by a separate commit does not necessarily
record the agent branch as merged, so its recovery branch may remain. Cleanup does
not push, switch branches, or rewrite history.
