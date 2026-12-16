# CLAUDE.md

## Language

This project is open source, so all prose committed to the repository must be in English — documentation, comments, commit
messages, user-facing strings, configuration. The only exception is internationalization resources, whose content stays in
its target language.

This applies to content brought in from elsewhere too: anything installed into the repository, such as a skill or a
template, gets translated to English before it is committed. Conversation with the user is not restricted.

<!-- setup-agent:workflow:begin -->

## Workflow

This section only sets what gets invoked before starting work and before delivery, in what order, and when to
skip a step; how each step is done is up to the corresponding skill.
When unsure, report back: stop, spell out what needs deciding (with the options) or what information is missing,
together with what you have already found out, and let the recipient of the report (the user, or the dispatcher
passing it on to the user) decide before going on; do not decide for yourself.

- When you are a subagent, do only the task dispatched to you, and do it yourself and hand it back: dispatch no further
  subagents, do not push, merge or open a PR, and skip the self-checks before delivery in the instruction file's
  workflow; to confirm the change works, run only the tests that directly cover this change of yours, not the full test
  suites, lint, type checking or builds. Where the task dispatched to you is itself one of the self-checks (such as
  adding tests or a review), do it as the dispatch and your own definition say. Before starting, only read the project
  context, with no fetch and no branch alignment. The self-checks are run by whoever dispatched you, once all the tasks
  have been handed back. Subagents that each dispatch again and each self-check do so uncoordinated, and together
  saturate the machine.
  A subagent is an agent dispatched by another agent to do a specific task and hand it back to that agent when done, however
  it was dispatched (a subagent mechanism, a separately opened session and so on) and whether or not it works on a branch
  or working copy of its own: when the task description, your definition or your system prompt says you hand back to
  another agent, you are a subagent; delivery is done only by the agent answering directly to the user; when the user
  directly asks a subagent to push, merge or open a PR, it becomes the deliverer and runs the workflow's self-checks
  before delivering. When dispatching a subagent, write "you are a subagent; hand back when done" in the task description:
  some subagents can only recognize their role from there.

### Before starting work

- Make sure the branch is up to date first: fetch only the branch the current branch merges back into (no need to
  fetch everything), then check whether the current branch is behind it, and align it before doing anything else;
  aligning never rewrites the history of a branch that has been pushed and is not exclusively yours.
- Pick up the project context via the `agent-docs` skill.

### Before delivery

The self-check targets one **complete delivery** covering all of this round's changes, not every single edit —
an intermediate commit does not count either; changes a subagent hands back (including those it made on a branch of its
own and you merge in) count as this round's changes too, merging them in is not a delivery, and the self-check runs once
all of them are in; the self-check runs even when you did not touch the code yourself. A user request to push, open a PR or merge counts as
delivery too.
At delivery:

- If anything needs the user (a decision awaiting sign-off, a question to ask, a change the user said they
  wanted to see first, a significant call you made yourself), report back and wait for their feedback, then
  re-judge once you have acted on it.
- Otherwise, self-check item by item in the following order:

1. **Change check**: review this round's changes via the `agent-change-check` skill; only move on once the review
   passes, or the user has settled the remaining findings and the changes they decided on have been made.
2. **Documentation update**: when this round's changes call for updating the docs that later readers rely on,
   update them via the `agent-docs` skill.
3. **Formatting and checks**: first run the project's agreed formatting commands to rewrite the code, then run the
   checks by the scope of the change and confirm they all pass; if they do not, fix, then re-determine the scope from
   the changes as they now stand and run again (a fix that changes behavior, logic or UI goes through "Changed
   behavior, logic or UI again" below).
   Where this delivery goes through the project's merge flow and that flow aligns the branch with the latest target
   branch, only format and commit this round's changes here, and run the checks once, after it aligns and before the
   merge or push: by then the target branch's new code is in, so there is no need to check once before aligning and
   again after. Whatever the merge flow's own verification after aligning covers is not run separately; checks it does
   not cover are run right after, before the user is asked to confirm the merge or push.
   Where behavior, logic or UI is changed within the merge flow to pass the checks or resolve conflicts, stop before
   the merge or push, go through "Changed behavior, logic or UI again" below, then return to the merge flow.
   Without a merge flow, or with one that does not align, run them here; checks deferred to the merge flow that did
   not get run there (the flow was aborted, or delivery no longer goes through it) are run here before delivery —
   formatting and committing alone do not count as having run the checks. Scope:

   - **The full set** is the check commands the project states in its instruction file or docs (whichever of format
     checks, type checking, lint, build, and tests it states). If it states none, take the local check commands of those
     kinds that the project configuration already has as the full set (excluding anything with external side effects,
     such as publishing or deploying), and tell the user to write the full set into the instruction file; if there are
     none at all, tell the user there are no checks to run this time.
   - **Changes only to files that the build, type checking, and tests never read** (usually docs, instruction files, and
     skill and subagent definitions; files of this kind that a build or test validates, and the configuration files of
     format checks and lint, do not count): run only the format checks and lint that cover those files; if there are
     none, run nothing and tell the user.
   - **Apart from files of that kind, changes only within one package or module**, for which the project states its own
     check commands in its instruction file or docs, and which no other package depends on: run that package's checks,
     and run the checks for the files outside the package as in the previous bullet.
   - **Everything else runs the full set**: changes to a shared layer that many places depend on (shared code and types,
     a package that other packages depend on, the configuration of formatting, type checking, build, tests, and lint,
     dependency versions), changes spanning several packages, or a case that cannot be judged.

   The changes that set the scope are only the branch's own: all of its changes relative to the point where it diverged
   from the target branch (relative to before the change, for changes made directly on the target branch). Code a
   rebase or merge brings in from the target branch does not count as a change, and code on the target branch is
   treated as already checked; count from the new divergence point afterwards, with the places changed while resolving
   conflicts included. The grouping in the bullets above (whether a file is read by the build or tests, whether a
   package is depended on by other packages, which check configurations apply), however, is judged on the code after
   the rebase or merge. Where new code brought in would call for a re-run, none is needed when the branch's changes are
   all of the "files that the build, type checking, and tests never read" kind, those files are the same as when the
   format checks and lint covering them passed in this session, and the code brought in since has not touched the
   configuration of those format checks and lint, the commands written down for them, or the tool versions: the check
   results cannot change then.

   Where it is already settled that the checks will run again later on code that contains this change (run by you, later
   in this same task), and this change can stay local until that run passes (not pushed, no PR; a merge flow that
   pushes at once or merges on the remote does not count), do not run them now: that run's result stands in for this
   one. For example, when several branches are merged locally into the same target branch one after another, each later
   branch is checked only once aligned with the target branch that already holds the earlier changes, so the checks run
   once, on the final merge result. A check run to decide whether a branch may be rewritten (such as verifying its
   unpushed commits before rebasing it onto its target branch while aligning) runs on the spot and is not stood in for
   by a later one. When asking the user to confirm a merge or reporting check results, say that this change has not
   been checked yet and which run stands in for it. When that run sets its scope, the stood-in changes count as changes,
   not as already checked because they are now in the target branch; if that run fails, trace which change the failing
   part comes from, and fix one that belongs to the stood-in changes on its own, not mixed into another branch's
   commits; if that run does not complete, run the checks on the current code with the scope set by the stood-in
   changes. When unsure whether that run will certainly happen, or whether it will contain this change, run them as
   usual.

Formatting and checks run only as the "Formatting and checks" step sets out, before delivery (push, PR or merge);
the earlier steps do not run them separately (the related tests a step runs to confirm its own change, and the tests
the test-adding subagent runs as its definition says, do not count).

- **Changed behavior, logic or UI again** (in response to the change check, to preview feedback, to pass the checks,
  or while resolving conflicts, including changes handed to a subagent): walk this new change through again from the
  first relevant step; purely mechanical fixes such as formatting or type annotations do not go through again.
- **The same content is not re-run**: if the content has not changed since the self-check (such as only
  squashing), a later push, PR or merge does not redo it; if a rebase or merge brought in new code from the target
  branch after the checks, re-run the checks (the scope above sets what to run and the cases that need no re-run).

### This project

- For "Formatting and checks", run `pnpm check:affected --base <target>` in place of the generic
  single-package and full-set scope rules above. Give it the branch this round targets, or the starting commit
  for work on the target branch. Use `--plan` to inspect the selected commands before running them. The command
  includes local edits, expands workspace dependents, and reports any unowned files requiring the full set.
  Each package supplies its `check` script or individual validation commands. Declare file inputs read directly
  by a package's build or tests in its `package.json` `checkInputs` array and packages built or consumed directly
  in its `checkDependencies` array. Map shared files to their workspace consumers in the root manifest's
  `sharedCheckInputs`. These patterns are relative to the workspace root.
  Run direct verification where the changed behavior calls for it, including browser verification for UI changes.
  Use the checks selected for the affected scope to decide whether delivery can proceed.
- The full set of checks for "Formatting and checks", run from the repository root in this order: `pnpm typecheck`,
  `pnpm test`, `pnpm build`, then `pnpm check:seo` (it checks the homepage output that `pnpm build` generates). No
  formatter or lint is configured.

<!-- setup-agent:workflow:end -->
