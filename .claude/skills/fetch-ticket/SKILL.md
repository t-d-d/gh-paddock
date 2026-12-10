---
name: fetch-ticket
description: "Gather everything needed to work on a GitHub issue: its body, labels, blockers, the parent issue and the issues it points to, and the written rules that bind it. Run first whenever given an issue number."
argument-hint: "<issue-number>"
metadata:
  # A copy. Before editing it, read https://github.com/t-d-d/skills/blob/main/skills/vendor-skills/SKILL.md
  credits:
    - skill: fetch-ticket
      url: "https://github.com/t-d-d/skills/blob/87268e777e4ee02938c8cbdb61717eb598a3fdae/skills/fetch-ticket/SKILL.md"
---

# Fetch a ticket

Gather context for the issue you were given. Read § Running it here first:
it names, for this repo, what the steps below describe by purpose.

1. **Fetch the issue**: title, body, state and labels.
   `gh api repos/{owner}/{repo}/issues/<number>`.
2. **Stop if it is not yours to start.** That means it is closed, it
   carries the label that holds a ticket for a person, or another session's
   pull request for it is already open. Say which in a comment on the
   issue, and stop. If the open pull request is your own, carry on with it.
3. **Check the blockers.** The issue's dependencies list them
   (`gh api repos/{owner}/{repo}/issues/<number>/dependencies/blocked_by`),
   and nothing else does: a blocker named in the body is not one. Fetch
   each one's state. The list leaves out a blocker you cannot see, but the
   issue's `issue_dependencies_summary.blocked_by` from step 1 still counts
   it, so where that count is more than the open ones you found, an open
   blocker is hidden from you. If any is open, say so in a comment on the
   issue and stop. A closed
   Human chore records its result in its closing comment. Read it when the
   issue says it needs that result.
4. **Read the comments** for anything the body does not already say. A
   well-written issue has nothing new there.
5. **Follow the links.** Read the parent issue the body names, and every
   issue it cites. Decisions live in issues, not in the repo.
6. **Check the written rules** and read every one that matches the work.

Then state, before writing any code:

- what the issue delivers, in one or two sentences
- its acceptance criteria, copied exactly
- the rules that bind it
- anything in the issue that conflicts with a rule or with the parent.
  If there is a conflict, report it in a comment on the issue and stop.

## Running it here

- **GitHub:** read the `github-tooling` skill first if you have not used
  GitHub this session.
- **Hold label:** `mode: human`.
- **Parent:** the `Parent PRD: #N` line names it, an issue labelled
  `type: prd`.
- **Written rules:** run the `constraints` skill, which lists the files in
  `docs/constraints/` that match the work.
