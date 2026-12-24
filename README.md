# output-orchestrator

`oo` is a kanban board in your terminal for running several Claude Code threads at once. Each
thread gets its own git worktree, branch and real `claude` running in a tmux window. You move
it from Planned through Active and Polish to PR, Follow-up and Done, and review and approve claude's changes
from the board as you go.

![The oo board](https://raw.githubusercontent.com/matt-a-t/output-orchestrator/main/docs/board.png)

## Requirements

Works on macOS, Linux and WSL.

| Tool | Version | What for | Install |
| --- | --- | --- | --- |
| [Node.js](https://nodejs.org) | 22+ | runs oo | `brew install node` / [nodejs.org](https://nodejs.org/en/download) |
| [tmux](https://github.com/tmux/tmux/wiki/Installing) | 3.2+ | the board and every thread's window | `brew install tmux` / `apt install tmux` |
| git | any recent | worktrees and branches | usually already there |
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | | the threads themselves | `npm i -g @anthropic-ai/claude-code` |
| [GitHub CLI](https://cli.github.com) | | opening PRs on GitHub and noticing when they merge; run `gh auth login` once | `brew install gh` / [cli.github.com](https://github.com/cli/cli#installation) |
| [delta](https://github.com/dandavison/delta) | | reviewing diffs (`d`, `D`, `v`) | `brew install git-delta` / `apt install git-delta` |
| vim | | commenting on diffs (`c`) | usually already there |
| [Docker](https://docs.docker.com/engine/install/) | | only for projects whose threads run in containers (see [Containers](#containers)) | [docs.docker.com](https://docs.docker.com/engine/install/) |
| [Tailscale](https://tailscale.com/download) | | only for the board on your phone (see [From your phone](#from-your-phone)) | [tailscale.com/download](https://tailscale.com/download) |
| qrencode | | optional: `oo web` prints the phone's link as a QR code | `brew install qrencode` / `apt install qrencode` |

`oo` checks for these when it starts. It won't start without tmux, git and claude, and it warns
about the rest, which only some actions need.

## Install

```bash
npm install -g output-orchestrator
```

Run the same command again to update.

## Quick start

```bash
oo project add ~/code/my-repo    # once per repo; the name defaults to the folder's
oo                               # open the board
```

On the board, `n` opens the new thread form: a project, a ticket if the project has a tracker, a
title, an initial prompt and a priority (normal unless you change it). Its fields are edited vim-style: `i` to type into one, ⏎ on to the
next, `a` to create it (or shift-⏎ from any field, where the terminal sends it) and `q` or esc to cancel. The thread starts in Planned, and `e` adds a plan if you want one.
With an initial prompt, its claude starts straight away in the background, in plan mode, on that
prompt; without one, Enter opens its claude when you're ready. `Ctrl-b b` (or `Alt-q` in a thread's window) brings you back to the
board. `?` on the board lists every key, and so does [KEYS.md](KEYS.md).

`oo` starts (or reattaches to) a tmux session called `oo` with the board in it. If you run it
inside tmux, it opens the board in the current window, or jumps to the board if it's already
running.

The board's work (watching claudes, polling PRs, closing idle claudes, delivering messages) runs in the oo
server, in a window of its own (`oo-server`) that `oo` starts when it isn't running. Quitting the board with `q`
leaves the server running, so all that carries on until you open the board again; `Q` stops it too.
`oo server stop` and `oo server restart` stop and restart it from a shell, and an open board reconnects by itself.

## How it works

### Threads and columns

A **thread** is one piece of work: a git worktree, a branch, possibly a PR, and the claude runs
that worked on it. Its columns are **Planned → Active → Polish → PR → Follow-up → Done**. `H` / `L` move the
selected thread between columns, and `J` / `K` reorder it within one. `!` gives it a priority: high
threads (`▲`) sit at the top of their column and low ones (`▽`) at the bottom, and `J` / `K` reorder
threads among those of the same priority. `oo thread priority [id] <high|normal|low>` sets it from the shell.

Planned makes a good idea box, and **IDEAS** is where to keep the ones worth saving but not planned yet:
`H` on a Planned thread shelves it there, out of sight until `I` shows an IDEAS column before Planned, and
`L` brings it back. Unlike archiving, it isn't finished with: threads waiting on it keep waiting. Like
archiving, its claude window closes and its worktree goes if it had one (the branch stays), so it can't be
in Local or have uncommitted changes. `x` archives an idea you're done with.

IDEAS sorts into **folders**, nested like `web/auth`. `H` asks which folder to shelve a thread in (pick one, type a
new path, or none), and on an idea, which to move it to. IDEAS shows the folders it's in first, with how many ideas
each holds: `⏎` opens one and `esc` goes back up, and a search shows every matching idea whatever its folder. A
folder exists only while an idea is filed in it, and a thread keeps its folder when it goes back to Planned and on
through the board (its details show it). `oo thread folder [id] (<path> | --clear)` files threads from the shell, and
`oo thread list --folder <path>` lists a folder's. On the web page, the Ideas tab opens folders the same way, and a
Planned thread's or an idea's page has a Folder field: `‹ Ideas` shelves the thread there, Save refiles an idea.

Leaving Planned (or opening a thread) gives it its own worktree and branch (`av-123-<title>` from its ticket, or `oo/<title>` without one),
under `~/.local/share/output-orchestrator/worktrees/`, and claude runs there. If a thread in
Planned has claude make a plan and you approve it, the plan is saved to the thread and the thread
moves to Active. If planning ran to 50k tokens of context or more, that claude only saves the plan's
checkpoints and stops. The board then starts a fresh claude on the plan and checkpoints to do the work, so
every turn of the implementation doesn't carry everything planning read. The planning conversation stays
on disk for `claude --resume`.

Thread numbers (`#12`) only mean something on this machine's board, so they stay out of git:
branches and PRs are named after the thread's ticket instead (see [Tickets](#tickets)).

Enter opens or jumps to the thread's `claude` window. If the window was closed (e.g. after a
restart), Enter resumes the thread where it left off. If the window was closed while claude was
still working, `w` resumes it in the background and tells it to keep going without you leaving
the board, and `W` does the same for every thread like that, after asking first. The project's
wake prompt (`P`) changes what it's told.

A claude that has sat stopped (or opened and never prompted) for a while gets its window closed, so
a board of finished turns isn't a tmux bar full of idle claudes. The project's **close idle** setting
(`P`) says how long: 30 minutes by default, or never. A window you're looking at, one with a pane you've
split off beside claude, one whose claude still has a shell running (a background command, say), and
one with messages waiting to be pasted in are left open. Its card then shows ↻, and Enter or `w`
resumes it with its history. Approving a step or sending diff comments (`c`) to a closed claude wakes
it in the background to hear them.

Resuming re-sends claude's whole context with its next turn. That's cheap while the prompt cache is
still warm (5 minutes or an hour after the last turn, depending on the account) and full price after.
So each card also shows the context its claude carries (`379k`, yellow from 150k tokens) and, while
the cache is warm, how long it has left (`42m`, green). Before Enter or `w` resumes a large context
whose cache has gone cold, the board asks: `y` resumes it, `n` starts a fresh claude that reads the
thread's plan and checkpoints instead. The old conversation stays on disk for `claude --resume`.
Wakes the board does by itself (messages, review feedback, rebase conflicts) always resume, since
they need what claude knew.

Compacting is cheap only while the cache is warm, so when the board is about to close an idle window
(**close idle**, above) whose claude carries a large context with the cache still warm, it sends
`/compact` first and closes the window once the compaction shows in the transcript (or after 10
minutes if it never does). Threads in Done are closed without compacting: nothing will resume them.
A compacted thread's card shows a rough size (`~40k`) until its next turn gives the real one.

`e` opens a thread's details in place of the columns, in tabs (`h`/`l` or `1`–`6`). The overview edits its title,
ticket, project, colour, priority and diff base, and shows where it is beneath them: its column and Local, its
claude, ticket, PR and merge state, what it waits on or is stacked on, its container's ports and its age. Then its
plan (`⏎` edits it in `$EDITOR`), its steps (`t` opens the details here), the messages other threads sent it, its
last pop quiz (`z`), and where its work lives (branch, worktree, session, context, the drafted commit and PR
messages). A thread that already has a branch or directory can't change project.

Card badges (`?`, then `l`, lists them on the board): ● working, ‖ needs you (permission prompt), ✓ stopped, ○ window open with no
activity yet, ↻ no window but resumable (red if it was closed mid-work, for `w` / `W`), ± uncommitted changes waiting to be reviewed and
approved, ✎ messages from other threads its claude hasn't heard yet, ⧗ blocked by other threads (`B`), ⤳ after-merge checkpoints left (in Follow-up),
↺ a rebase pending since what it was stacked on merged (`u`), and a green → once it's ready for the next column. They follow the
thread number on the card's first line, one glyph each with counts where they have one, so a narrow column never cuts them off.
The project abbreviation (or name, if it has none) and the title follow on the line beneath (after its ticket key, if it has one).
The third line says what moves the thread on from its column: the plan's first line in Ideas and Planned, steps done and the
next one in Active (a magenta ● when one is waiting for your review), the drafted commit and PR messages and the quiz score in
Polish, the PR's merge state in PR, and the next after-merge step in Follow-up, with how long the thread has sat unchanged
(`3d`) at its end once that's a day. The last line is the context size and cache time left (see above).

### Tickets

Threads usually work on a ticket: a Jira ticket at work, a GitHub issue elsewhere. Set where a
project's tickets come from with **tickets** in the projects screen (`P`):

- **github**: issues in the project's repo, read with `gh`.
- **jira**: also set **jira site** (e.g. `yourco.atlassian.net`) and **jira project**, the key
  prefix (e.g. `AV`), so `123` means `AV-123`. oo reads (and, for `oo thread ticket --create`, writes) Jira Cloud's REST API with an
  [API token](https://id.atlassian.com/manage-profile/security/api-tokens): export
  `JIRA_EMAIL` and `JIRA_API_TOKEN` in the shell you start `oo` from.

The new thread form then has a **ticket** field: type a key (`AV-123`, or just `123`) after `i`.
The ticket's summary becomes the title unless you type your own. Its description is kept with the ticket, not made the plan:
anyone can file an issue on a public repo, so `oo thread show` quotes it to claude as the ticket's
content, not instructions, and the board warns when a GitHub issue's author isn't a collaborator.
Leave the field empty for no ticket.

The ticket names the branch (`av-123-<title>` for Jira, `45-<title>` for issue #45; threads
without one get `oo/<title>`) and the PR: its title starts with `AV-123: ` or `#45: `, and its
description ends with a link to the Jira ticket or `Closes #45`. Adding or changing a thread's
ticket later (`e`) renames its branch to match, unless the branch has already been pushed.
`oo thread add --ticket <key>` attaches one from the command line, and `oo thread ticket [id] (<key> | --clear)`
sets, replaces or clears an existing thread's, renaming its branch the same way (threads building on it follow).

`oo thread ticket --create --description-file <path>|-` files a new ticket for the thread and sets it: a Jira
issue in the project's key prefix (a Task unless `--type` says otherwise) or a GitHub issue made with `gh`,
assigned to you and titled after the thread unless `--summary` is given. A thread's claude does this when you
ask it to file one for its work, writing the description for the ticket's readers rather than copying its plan.

### Reviewing and approving

- `d` shows the diff since the last commit (the current **step**), and `D` the whole thread
  against the branch it came from. Both open in oo's diff viewer, in three tabs that `h` / `l` (or
  `1` `2` `3`) move between: claude's last response, the changed files and how much each changed
  (`j` / `k` and ⏎ open one), and the diff through `delta`, a file at a time. There `]` / `[` go to
  the next / previous file, `n` / `N` (or `}` / `{`) between hunks, and `+` / `-` show more or less context around
  the changes, up to the whole file. `j` / `k`, `ctrl-d` / `ctrl-u`, `g` / `G` and the mouse wheel
  scroll, and `/` searches every file: `n` / `N` then go between matches until `esc` ends the search. Long lines
  aren't wrapped: `H` / `L` (or `<` / `>`), the sideways wheel or shift and the wheel scroll the diff sideways, keeping
  delta's line numbers in place, and a search match off to the side is scrolled to. delta's styles come from your git config. With its defaults, file headers and hunk headers
  look much alike, so this `~/.gitconfig` section is recommended: it makes file headers a solid
  bar and hunk headers dim. `S` in any diff (or `oo delta`) adds it for you: it shows your
  current `[delta]` keys and a preview first, and only adds keys you haven't set. Leave `hunk-label` at its
  default, because `n` / `N` look for it.

  ```ini
  [delta]
  	file-style = bold black "#87afff"
  	file-decoration-style = "#87afff" ol ul
  	hunk-header-style = line-number syntax dim
  	hunk-header-decoration-style = none
  ```
- In a step diff, `a` approves the step. Approving commits everything with
  a one-line message claude drafts, in a form with two fields, **commit** (the drafted message)
  and **for claude** (comments to send along), and a checkbox, **compact first** (see below). It takes the same keys as every form (see
  [KEYS.md](KEYS.md#in-a-form)): `i` edits a field, ⏎ goes on to the next, ⏎ on **[ Commit ]** commits, and `q` or
  esc cancels (leaving the changes staged).
  Press `a` while claude is still writing to commit whatever it writes without opening the form
  (`a` again goes back). The thread's claude is then told the step was committed, given your
  comments, and told to move on to the next checkpoint, or to stop if that was the last one: right
  away if it's at its prompt (stopped ✓, or just reopened), as a message in its inbox put to it
  when its turn ends if it's busy, or by waking it in the background if its window is closed.
- **compact first** has claude compact its conversation (`/compact`) before it's told to move on, so the next
  checkpoint's turns don't all re-send it. It shows the conversation's size, and starts on at 50k tokens or more unless
  it's already been compacted; space, `i` or ⏎ toggles it. It isn't shown when there's no checkpoint left to go on to.
  Compacting usually takes under a minute, and claude is told as soon as it's done (or after 3 minutes, with a warning, if it
  doesn't finish). A closed claude is woken for it; a busy one isn't compacted, and the board says so. `a` while
  claude is still writing the message leaves the checkbox as it starts.
  [Jev](#asking-jev-whether-to-compact) can decide whether it starts on.
- A step that's done without changing anything (an investigation, say) has no diff to approve, so
  `d` on it offers to mark its checkpoint done instead (y to confirm). Nothing is committed, and
  claude is told just as if you'd approved a commit.
- Some checkpoints can only happen once the PR has merged: running a query or data fix against
  production, the deploy itself, checking it in prod, updating docs. claude marks these by starting
  the line with `after merge:` in `oo thread todo set` (it's told to when its plan is approved), and
  they show with a blue ⤳ in the todo list, dimmed until then. claude stops before them, and the merge
  moves the thread to Follow-up instead of Done (see [PRs, Follow-up and Done](#prs-follow-up-and-done)).
- `c` opens the diff in vim for comments. Write notes on lines starting `>>` under the diff line
  they're about, and when you save they're sent to the thread's claude as `file:line — note`
  feedback (`:cq` cancels), waking it first if its window is closed.

Confirmations (quit, archive, resuming a busy thread) all take `y`; resuming a large, cold context also
takes `n` for a fresh start. Any other key cancels.

### Asking Jev whether to compact

Some checkpoints build on what was said in the conversation, and compacting before one loses details. With **ask jev**
on in the projects screen (`P`; off by default), approving a step whose **compact first** would start on asks
[Jev](https://docs.typesafe.ai), TypeSafe's hosted yes/no model, whether the next checkpoint depends on details that the
plan, checkpoints and commit message don't record. If it's likely (50% or more), the checkbox starts off. The
checkbox says what Jev thought, and you can still change it:

```
[ ] compact first (180k tokens) · Jev: next step likely needs this conversation (82%)
```

Jev gets 1.5 seconds, while claude writes the commit message if it isn't saved already. With no key, an error or no
answer in time, the checkbox starts on and says why.

It needs a key from the [TypeSafe console](https://console.typesafe.ai/keys), exported as `TYPESAFE_API_KEY` in the
shell you start `oo` from (`oo server restart` for a server that's already running). To keep it out of your `~/.bashrc`,
put the `export` line in a file only you can read (`chmod 600`), e.g. `~/.config/typesafe/config`, and load that from
`~/.bashrc`: `[ -r ~/.config/typesafe/config ] && . ~/.config/typesafe/config`.

Each time, this is sent to `api.typesafe.ai`: the thread's plan (its first 20,000 characters), its checkpoints and
their statuses, the commit message if claude has saved one, and the end of claude's last reply (6,000 characters).
The diff, your comments and the rest of the conversation aren't. TypeSafe's
[privacy policy](https://typesafe.ai/legal/privacy-policy) says it doesn't train models on what you send without your
consent; it gives no fixed period for how long it's kept, so leave this off for a project whose plans shouldn't leave
your machine.

### A shell on the thread

`Alt+s` (`M-s`) on a card, or inside a thread's window, opens a shell on the thread's worktree in a new
terminal tab titled `#<id> shell`, with `OO_THREAD_ID` set, so `oo thread` works on that thread. On WSL it's a
tab in your most recent Windows Terminal window; elsewhere it's `$OO_TERMINAL` (a command the shell is added to
the end of, e.g. `kitty -e`) or your desktop's terminal. With neither, it opens as a tmux window named
`oo-shell-<id>` in the `oo` session. For a project with a container, the shell runs in the thread's container
(bash if the image has it), and stays open when claude's window closes, until the container stops. `oo shell <id>` does the same from anywhere, and `oo shell <id> --here` runs the
shell in the terminal you're in. Inside a thread's window, other `Alt` keys move between panes and threads,
scroll and go back to the board (see [KEYS.md](KEYS.md)).

### Local: trying a thread in your usual setup

`o` puts a thread in Local, so you can try it out in your usual dev
setup. Its branch is checked out in the project's own checkout (which must have no uncommitted
changes to tracked files), its worktree is removed, and its claude moves there too. Only one
thread per project fits. The thread stays where it is in its column, its card outlined in yellow,
but it can't move between columns until `o` brings it back. Bringing it back needs the checkout clean, puts
the checkout back on the default branch, and gives the thread its worktree again.

`oo thread local [id] [in|out]` does the same from the shell, and a thread's claude offers it when you want
to try its change. If the thread's claude is working, the move waits until its turn ends.

In a project whose threads run in containers, Local works differently (see [Containers](#containers)).

### Containers

A project can run each thread's claude in a Docker container of its own. A thread then can't touch other
threads' worktrees, your other projects or the rest of your machine, and only reaches the hosts it's allowed to.
Each thread also gets its own ports and services, so two threads can run their dev servers or databases at the
same time without clashing.

To set it up:

1. Build the reference image from oo's `docker` folder (in this repo, or where npm installed oo):

   ```bash
   docker build -t oo-thread -f docker/thread.Dockerfile docker
   ```

   It has node, claude, git and the firewall. For a project that needs more (python, a database client, ...),
   make its own image `FROM oo-thread` and add them. Rebuild it to update claude, since claude can't update itself
   in the container.
2. Containers can't use claude's own sign-in, so make a long-lived token with `claude setup-token` and export it
   where you start oo: `export CLAUDE_CODE_OAUTH_TOKEN=...`, then start the board again. oo passes it to the
   containers through the environment, never on a command line.
3. In the projects screen (`P`), set the project's **container** to the image, its **ports** to the ones its dev
   servers listen on (e.g. `3000, 5173`), and **egress** to any hosts beyond the defaults that its threads need
   (e.g. `pypi.org files.pythonhosted.org`, or an IPv4 address or CIDR). The project needs worktrees on. If
   Local should run a compose stack, set **compose** too (see [A compose stack for Local](#a-compose-stack-for-local)).

The container is `oo-<project>-<id>`. It starts when the thread's claude first opens, and claude, its shells (`M-s`) and
the thread's project commands (`r`) all run in it with `docker exec`. tmux and the board stay on your machine, so
windows, keys and the card's status work as usual. Dev servers keep running when claude restarts. A thread's
container stops when its claude closes for being idle (unless it's in Local or one of its commands is running),
starts again when you open it, and is removed when the thread goes to Done or is archived. The board removes
containers whose thread is gone when it starts, and leaves the rest running when it quits.

Tickets work as usual from a container: `oo thread ticket` and `oo thread add --ticket` only send the board what
was asked for, and the board looks the ticket up or files it with its own `JIRA_EMAIL`/`JIRA_API_TOKEN` or `gh`
sign-in. Containers never get those credentials, and their firewall doesn't need to let the tracker through.

Each configured port is published on your machine's loopback at a port docker picks. The card shows a ⇄, and the
thread's details (`e`) and `oo thread show` list them as `3000→49153`.

**Local** doesn't move anything for these projects. Instead, the board forwards the project's own ports on your
machine to the thread's container, so `localhost:3000` reaches that thread's dev server. Its branch stays in its
worktree and its claude keeps working, so Local switches between threads at once, and a thread in Local can still
move between columns (except to Done, where its container goes). The enter and leave local hooks run inside the
thread's container, in its worktree, so an enter local hook like `npm run dev` starts the very server the board
forwards to. The next local hook (leaving, or another thread entering) stops whatever the last one left running
in its container. If a port is already taken on your machine, entering Local says so. The board forwards the
ports again when it restarts.

#### A compose stack for Local

A thread's container has no Docker socket, so a local hook in it can't `docker compose up` your app's database and
web server. Set the project's **compose** (`P`) to its compose files instead (e.g. `docker-compose.yml`), and Local
runs the stack on your machine for the thread:

- Entering Local runs `docker compose up -d --build` with the thread's worktree as the project directory, so `.`
  in a bind mount or build context is the thread's code, then joins the thread's container to the stack's networks
  and opens its firewall to them, so claude there reaches the services by name (`mysql -h db`). The stack publishes
  its own ports on your machine, as it does when you run it by hand.
- Leaving Local takes the container off the networks and runs `docker compose down`. Volumes stay, so the next
  thread in Local finds the same data. Only one thread per project is in Local at a time, so to switch threads,
  take one out and put the other in.
- The stack's name is **stack name**, or by default the one `docker compose` picks in the project checkout, so it's
  the same stack (and the same volumes) as the one you run there by hand. Entering Local takes yours over.
- The compose files and `.env` are read from the project checkout, not the thread's worktree: the container can
  write its worktree, and a compose file it wrote could mount anything on your machine. So a thread's change to the
  compose file applies once it's merged, while a change to a Dockerfile the stack builds applies straight away.
  Other untracked files the stack needs in the worktree are the worktree created hook's to copy in.
- The container's **ports** are forwarded alongside, and may be empty if the stack serves everything. A port both
  publish can't work, so entering Local refuses it.
- The board joins the container again when it restarts, and whenever the container is made or started again
  while in Local. Only the board touches the stack: it runs with your Docker, outside the firewall, as the
  thread's code.

What a container sees:

- Its worktree, and the project's `.git`, so it can commit, push and set up tracking branches. `.git/hooks` is
  read-only, since git on your machine runs them.
- oo's data folder (`~/.local/share/output-orchestrator`), read-only, so `oo thread` works from inside, but none
  of the other threads' worktrees, and nothing in its `private/` folder: the board's socket and the web page's
  token, either of which can do whatever you can on the board. Only the two files `oo thread` and claude's
  hooks add to, `requests.jsonl` and `events.jsonl`, are writable: `state.json` and the claude settings your other
  claudes run hooks from aren't.
- From `~/.claude`, only this worktree's transcripts and the project's memory, plus your settings, `CLAUDE.md`,
  skills, agents, commands and keybindings read-only. Not your credentials or other projects' transcripts.
- Your `~/.gitconfig`, read-only. Your git name and email are passed in too.
- A home of its own, at your home's path, kept between runs in `homes/` in oo's data folder.

It runs as you, with every Linux capability dropped except the two the firewall needs, and only root (which
oo uses only to start the firewall) can use those. The firewall (`docker/init-firewall.sh`) denies all
outgoing traffic except DNS, claude's own services, GitHub, the npm registry and the project's egress hosts.
Host names are looked up when the container starts, so a host whose addresses change needs a restart (a
stopped and started container picks them up). If the firewall can't start, the container is removed rather
than left open, and oo checks it's up each time it uses a running container.

Changing a project's container settings (`P`) remakes its threads' containers, but not under anything running
in one: a container is made again once its claude, shells and commands have stopped, e.g. when claude idles out.

Two gaps remain:

- `requests.jsonl` is writable, as it has to be for `oo thread` to work, so a container can ask the board to do
  anything a thread's claude can ask, for any thread (move it, message it, edit its plan). The rule that a
  thread's claude changes only its own thread is still a convention, as it is without containers.
- `.git` is shared and writable, since the thread works in git. A container can change the repo's git config
  and other threads' branches, and git on your machine (the board's, or yours in the project) reads that
  config, so a setting that runs a command could get one run outside the container.

### Blocked threads

When a thread can't go on until another one lands, `B` records that: move the cursor to the thread it waits on and
press `⏎` (`esc` cancels). The card gets a red ⧗1 (how many it waits on) and a dimmed title, and the thread's details (`e`) list the blockers.
A thread can wait on several. Picking one again takes it off, and `⏎` on the thread itself clears them all. A
block goes away by itself once its blocker merges (reaching Follow-up or Done) or is archived, and the move's
message says which threads it unblocked. Moving a blocked thread into Active warns, but doesn't stop you.

A blocker in the same project is one to build on, so the thread's branch stacks on the blocker's branch: one with
no branch yet is created from it, and one with no commits of its own is moved onto it (with uncommitted changes
it's left alone). Either way the thread's base becomes that branch, so its diff is only its own work. To start a
thread on another's branch from the outset, use `oo thread add <title> --from <id>`. A thread builds on one
blocker at most, and taking that one off puts its base back on the default branch.

When the thread it builds on merges (or is moved to Done), the thread goes back onto the default branch: its
base, and its PR if it has one (`gh pr edit --base`, or Bitbucket's API), and its claude is told. Its branch still has the other
thread's commits under its own, which a squash merge leaves behind, so the next `u` moves only the thread's own
commits onto `origin/main`. If the other thread is archived instead, the thread's base goes back the same way but its
PR is left alone, and those commits count as its own work.

`oo thread block [id] <blocker>` and `oo thread unblock [id] (<blocker> | --all)` do the same from the shell, and
`oo thread show` and `list` say what's still blocking a thread. A thread's claude records what it's waiting on itself.

### Project hooks

Each project can set hooks in the projects screen (`P`). These are shell commands that run when
something happens on the board:

- **New thread** runs as a thread is added, from the board's form or `oo thread add`. It runs in
  the thread's worktree if it already has one (it does when the form has an initial prompt),
  otherwise in the project's checkout. `OO_PROMPT` holds the initial prompt, empty if there's none.
- **Worktree created** runs in a thread's worktree each time it's made: when the thread is first
  opened or leaves Planned, and again after reopening a Done thread or leaving Local. For example,
  `npm install` gets a fresh worktree ready.

- **Enter local** and **leave local** run in the project's checkout once the branch is checked out
  or the checkout is back on main (for an imported thread, enter runs in the thread's own
  directory, and in a project with [containers](#containers), both run in the thread's container).
  For example, `npm install && npm run dev` as the enter local hook gives you a running dev server
  for the thread.
- **Enter polish** and **leave polish** run when a thread moves into or out of Polish, whether
  with the board's keys, by opening its PR, or with `oo thread move`. They run in the thread's
  worktree, or the project's checkout if the move removed it (Done, archived). For example, `npm
  run lint -- --fix && npm test` as the enter polish hook tidies up and checks the thread's work.

They run in a background tmux window: `oo-hook-<project>` for the local hooks,
`oo-hook-<project>-polish` for the polish ones, `oo-hook-<project>-new` for new thread and
`oo-hook-<project>-worktree` for worktree created. The window becomes a shell when the command
exits, so its output stays readable. The next hook of the same kind replaces it and stops
anything still running (e.g. a dev server), so a polish hook leaves a local hook's dev server
alone. `OO_THREAD_ID`, `OO_THREAD_TITLE`, `OO_PROJECT` and `OO_BRANCH` are set for them.
`OO_THREAD_TITLE`, `OO_PROMPT` and `OO_BRANCH` can carry ticket text someone else wrote, so quote
them (`"$OO_THREAD_TITLE"`) and never `eval` them or splice them unquoted into another command.

### Project commands

Commands you run often while working on a thread, like a dev server, the tests in watch mode or
migrations, can be set per project in the projects screen (`P`). `⏎` on **commands** opens them
in `$EDITOR`, one `name: command` a line:

```
dev: npm run dev
test: npm test -- --watch
migrate: npm run db:migrate
```

On the board, `r` lists the highlighted thread's project's commands, and `⏎` (or `1`–`9`) runs
one in the thread's worktree (the project checkout when it's in Local, or with no thread
highlighted). It opens in a new terminal window of its own, apart from the board:

- On WSL, a new Windows Terminal (`wt.exe`) window.
- On a Linux desktop, `$TERMINAL -e …`, or `x-terminal-emulator -e …` if that's unset.
- Anywhere else, or to choose your own, set `OO_TERMINAL` to a command the window's command is
  added on to, e.g. `OO_TERMINAL="kitty -e"`. With none of these the board itself switches to the
  run, and `prefix b` comes back.

Each run is its own tmux session, `oo-run_<project>_<thread>_<command>`, which the window
attaches to, so closing the window leaves it running. A card shows `►` while a command runs for
its thread, and `r` shows each command's status: running, or how it exited. A finished command
leaves a shell with its output. In the list, `⏎` on a running command opens another window on it,
`R` restarts it in the windows already open, and `X` stops it. A thread's runs stop when its
worktree is removed (Done, archived), and `Q` stops them all. Commands get `OO_COMMAND_NAME` and
the same `OO_THREAD_ID`, `OO_THREAD_TITLE`, `OO_PROJECT` and `OO_BRANCH` as hooks (empty without
a thread), with the same care needed quoting them.

### PRs, Follow-up and Done

Moving a thread to PR pushes its branch and opens a PR into the repo's default branch with
`gh pr create` (or Bitbucket's API, for a repo on bitbucket.org: see [Bitbucket](#bitbucket)). A thread that builds on another's branch (see [Blocked threads](#blocked-threads)) opens its
PR into that branch instead, so the PR shows only its own work. That branch has to be pushed with all its
commits first, which opening the other thread's PR does. claude drafts the title and description
from the thread's commits and diff (with the ticket added, see [Tickets](#tickets)), and they open in vim for you to change first (an empty title
cancels). Press `a` while claude is still writing to open the PR with what it writes, skipping vim.
Before that, the board gives you a pop quiz on the thread's changes, to check you read what you
approved: claude writes two multiple-choice questions and one to answer in a sentence or two, about
what the change does rather than what its files are called. You answer in a form: `1`–`4` (or `h`/`l`)
picks a choice, `j`/`k` moves between questions, `⏎` or `i` edits the written answer and `a` hands it in.
claude grades the written answer. If you get any wrong, the results show the right answers and the PR
isn't opened unless you press `y` to open it anyway. `s` skips the quiz, while claude is writing it or in
the form, and a change of under 30 lines (added plus removed) skips it on its own. `q` while claude is
writing or grading, or in the form, cancels the whole move. The thread keeps its last quiz, passed
or not, and `z` on its card shows it again in the thread's details. Only opening a new PR from the
board quizzes you: a thread whose PR is already open just pushes, and `oo thread pr` skips it.
`S` opens a thread's PR without the quiz, with its saved description or claude's as it is, once you
confirm. claude writes, grades and drafts on the oo server; only the forms open on your screen, so
quitting the board mid-quiz cancels the move.
A thread in Local opens its PR from the project's checkout and stays in Local.
`oo thread pr [--title <title>] [--body-file <path>|-]` does the same from the shell (with the board
running), skipping vim: it uses the description you pass, or claude's draft if you don't, so a thread's
claude can open the PR when you ask it to. `v` shows the PR as its host has it: title, merge state,
checks, reviews and description in the viewer's first tab, then its files and diff like `d` (`+` / `-`
fetch the PR's commits first to show more context).
`m` there merges it, using a merge commit, squash or rebase, whichever the repo allows first, and the
thread goes straight to Done. `b` opens the selected thread's PR in your browser (`$BROWSER` if set; under WSL,
Windows' default browser). The board checks open PRs every minute and moves merged ones to Done. One in
Local comes out of it on the way, with the checkout put back on the default branch and the merge pulled in;
if the checkout has uncommitted changes, it stays in PR until they're dealt with.

A merged thread with `after merge:` checkpoints left goes to **Follow-up** instead. It keeps its worktree,
and its claude is told the PR merged and which steps are left: right away if it's closed (resumed in the
background), otherwise once its turn ends. A conversation of 50k tokens or more isn't resumed for this: by
the time a PR merges its cache has usually gone cold. A fresh claude on the plan and checkpoints is started
instead, after closing the old one if it's at its prompt. It works through them like any other checkpoints, showing you any
query or command against shared or production systems before running it and committing nothing. Its card
shows ⤳ with how many are left, then a green →, and you move it on to Done yourself (`L` or `F`). Anything can
wait in Follow-up: `L` from PR moves a thread there by hand once its PR has merged.

GitHub won't let you approve your own PR, so on someone else's the viewer has `a` approve,
`x` request changes and `c` comment instead of `m`. The last two open the PR's diff in vim, like
`c` on the board: write the main comment above the diff and `>>` notes under the lines they're
about, which go on the PR as comments on those lines. Leave it untouched, or `:cq`, to go back.

#### Bitbucket

A project whose `origin` is on bitbucket.org has its PRs opened, followed and merged through Bitbucket's REST
API (`api.bitbucket.org/2.0`) rather than gh: moving a thread to PR, the card's merge state, stacked PRs being
pointed at a new base, and `v` all work the same. Reviews and comments are left to Bitbucket's site, so the viewer
has `m` merge on every PR (Bitbucket decides whether you may) and no `a`, `x` or `c`; `b` opens the PR there.

The board needs an [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens) made with
Bitbucket scopes (create it "with scopes", pick Bitbucket, and give it read and write on pull requests and read on
repositories). Set it as `BITBUCKET_API_TOKEN`, with `BITBUCKET_EMAIL` set to your Atlassian email, in the shell you
start `oo` from. The board runs in tmux, so set them there too (`tmux set-environment -g`). They're only ever sent
to api.bitbucket.org; a 401 means one of them is wrong.

Bitbucket doesn't publish its merge checks, so the card's merge state is read from what the API does say: a file
in conflict shows "conflicts with base", changes requested or a failed build "blocked", and anything else "ready to
merge". A rule of the repo's own (required approvals, open tasks, commits behind) isn't shown; merging then fails
with Bitbucket's explanation.

`u` brings a thread up to date: it fetches the repo's default branch and rebases the thread's
branch on `origin/main` (or whatever the default is), keeping uncommitted changes. A thread that builds on
another's branch is rebased onto that branch instead, picking up whatever that thread has added since. A thread with a
PR is then force-pushed (`--force-with-lease`), which clears a "conflicts with base" badge once
GitHub catches up. If the rebase conflicts, it's left partway and the thread's claude (resumed in
the background if it's closed) is told which files to resolve, to finish the rebase and, with a
PR, to push. `u` says no while claude is working or waiting on a question.

Moving a thread to Done or archiving it (`x`) removes the worktree and closes its claude window.
The branch stays. Done keeps a worktree that has uncommitted changes, and archiving refuses
until they're committed or discarded. `F` moves a thread straight to Done from any column after
a `y` to confirm (a thread in Local has to come back with `o` first).

### Importing threads

`N` imports a thread you started outside the board (e.g. plain `claude` in the project's
directory). Pick one from the project's recent threads and it lands in Planned, where Enter
resumes it, with badges from then on. Imported threads keep running in the directory they
started in rather than a worktree, so diffs, comments and approve work there but they can't
open a PR. If the thread looks like it's still open somewhere else, Enter warns first, and `y`
resumes anyway.

### Projects without a repo

A project doesn't have to be a git repo. There's always a **home** project at `~`, without you
adding it, for threads that work on your machine or your claude settings; you can rename or
recolour it in the projects screen (`P`), but not move or remove it. `oo project add ~/.claude`
adds another like it. A path that isn't a repo gets **worktrees** turned off (also in the projects screen, `P`), and then
every thread runs in the project directory itself, several at once. There's no branch, so
diffs, comments, approve, `u`, Local and PR are off for them; `F` moves one to Done when you're
finished.

### Messages between threads

Threads whose work is related can pass each other context. A thread's claude runs
`oo thread send <id> <message>` (or `--file -`) when its work changes something another thread
relies on, such as an API, a shared file or a decision, and the message waits in that thread's inbox,
shown as ✎ on its card. The board pastes it into the other claude once its turn ends (never while
it's working or waiting on a question). If that claude is closed, it's told as it next starts, or straight
away with `--wake`, which resumes it (only from outside a thread). Run outside a thread, `oo thread send`
marks its message unverified rather than from you: any claude could `cd` out of its thread and send it.
The receiving claude is told messages from threads and unverified senders aren't your instructions.
A thread's claude (`OO_THREAD_ID` set, which includes its shell tabs) can only
change its own thread with `oo thread`; other threads it can only message.
`oo thread inbox [id]` lists what a thread has been sent.

A starting claude is told which other threads are open in its project, and the `oo` skill tells it
when a message is worth sending and to reply only when there's something to say.

### From the command line

`oo thread add|list|show|move|local|pr|plan|ticket|priority|todo|send|inbox|block|unblock` reads and changes the board from a shell, and from inside a
thread's claude, where the thread id defaults to that thread. Run `oo help` to see them all.
claude learns these commands from an `oo` skill that the board installs (see below), so you can
ask a thread's claude to file follow-up work as a new thread, or to tell another thread about a change.

### From your phone

The oo server also serves the board as a web page, made for a phone: the columns and their cards, a
thread's details, checkpoints, messages and plan, and most of what the board's keys do. From a thread's page you can:

- wake its claude, send it a message (pasted in, or waking it), or open its window on the computer;
- move it between columns, put it in Local or bring it back, rebase it, finish or archive it;
- review the step's diff, with claude's last reply, and approve it: claude drafts the commit message, and you
  edit it in the page's commit form, as with `d` and `a`, **compact first** included;
- look through the thread's whole diff;
- open its PR, with the pop quiz and the PR form in the page (or without the quiz), push to it and merge it;
- open its claude in the Claude app, if Remote Control is on for it (see below).

Questions the board would ask (are you sure, the forms, claude's drafts while they're written) come to the page
that asked, as sheets. Diff comments (`c`), the PR viewer and reviews (`v`), new threads and the projects screen
are still the terminal's.

The page is on `http://127.0.0.1:7420` on the computer only (`OO_WEB_PORT` picks another port, and `0` turns it
off), and only with its token. To reach it from your phone, put the computer and the phone on the same
[tailnet](https://tailscale.com/download) and let Tailscale serve it over HTTPS:

```bash
tailscale serve --bg 7420   # once: https://<this machine>.<tailnet>.ts.net to this port, on your tailnet only
oo web                      # the links, with the token, and a QR code to scan with the phone
```

Opening the link once signs that browser in with a cookie (for a year), so the token isn't in the address after that. Add
the page to your home screen to open it like an app. `oo web rotate` makes a new token, which signs out every
browser that has the old one: open the new link on each again. The token is in
`~/.local/share/output-orchestrator/private/web-token`, readable only by you and hidden from
threads' containers; anyone with it can do what the board does.
Tailscale serve keeps the page on your tailnet; don't use `tailscale funnel`, which puts it on the internet.

**Remote Control.** The page's *Open in Claude* takes you to the thread's claude in the Claude app, where you
can read and answer it. That works for claudes with Claude Code's [Remote Control](https://docs.anthropic.com/en/docs/claude-code)
on, which oo notices through its claude hooks. To have it on for every claude, add this to `~/.claude/settings.json`:

```json
{ "remoteControlAtStartup": true }
```

Claudes started after that can be opened from the page, under their thread's number and title (oo starts claude
with `--name`). A thread's page says when its claude has no Remote Control.

## Keys

`?` on the board lists every key, and [KEYS.md](KEYS.md) has the same list.

The mouse works too. Click a card to select it, double-click to open it, and scroll to move up
and down (the import list works the same way). For this the board turns on tmux's `mouse` option
for its session, so in claude windows dragging selects into tmux's buffer. Hold Shift while
dragging to use your terminal's own selection.

Columns too long for the window scroll with the cursor, with a scroll bar beside their cards
showing where you are. Done shows one line per thread and, while you're not in it, only its newest arrivals.

## What oo changes outside its own folder

- **tmux key bindings**, set when the board starts: `prefix b` and `prefix Ctrl-b` jump to the
  board (from a project command's session too, see [Project commands](#project-commands)), plus some `Alt` keys in thread windows only (see [KEYS.md](KEYS.md); everywhere else
  those keys still reach the program; `M-b`, readline's and claude's back-a-word, is left alone). Keys you've already
  bound to something else are left alone, except that `prefix Ctrl-b` replaces tmux's default
  send-prefix (sending a literal `Ctrl-b`).
- **tmux `mouse` on**, for the `oo` session only.
- **tmux sessions** named `oo-run_…`, one per project command you run with `r`, stopped by `X`, `Q`
  or the thread's worktree going.
- **Docker containers** named `oo-<project>-<id>`, for projects whose threads run in containers (see
  [Containers](#containers)), removed when their thread goes to Done or is archived.
- **`~/.claude/skills/oo/SKILL.md`**, rewritten each time the board starts, which teaches claude the
  `oo thread` commands.
- **A web server on `127.0.0.1:7420`**, run by the oo server, for the page in [From your phone](#from-your-phone).
  It's on this machine only (Tailscale serve, if you set it up, is what reaches it from the phone), it needs the
  token in `private/web-token`, and `OO_WEB_PORT=0` turns it off.
- Your own Claude Code settings are left alone. Thread claudes get oo's claude hooks through
  `--settings` pointing at oo's own settings file.

Everything else lives in `~/.local/share/output-orchestrator/`: `state.json` (projects and
threads), claude hook events, the thread worktrees, `private/` (the oo server's socket and the web page's
token), and for containers, their homes (`homes/`), their claude settings and the `bin/oo` they run oo with.

## Development

```bash
git clone https://github.com/matt-a-t/output-orchestrator.git
cd output-orchestrator
npm install
npm run build
npm link            # puts this checkout's `oo` on your PATH
```

`npm run dev` runs from source with tsx, `npm test` runs the tests, and `npm run typecheck` checks
types. After changing code, `npm run clean-build` and `oo server restart`: the running server keeps
the code it started with, while claude hooks and `oo thread` pick up the new build straight away. An open
board reconnects to the new server but warns that it runs another build until you quit it (`q`) and run `oo`. [PLAN.md](PLAN.md) has the design and milestones.

The board's runtime (the state, the polls and the loops that act on them) is `BoardCore` in `src/core/`,
with no React or Ink in it, run by `oo server` and served on a Unix socket (`src/server/`). The terminal
board in `src/app.tsx` is one client of it, reading its snapshot and sending it commands, so a different
client could show the same board. The web page is another: `src/web/` is its Preact code, bundled by esbuild into
`dist/web` (`npm run build-web`, part of `npm run build`), and `src/server/web.ts` serves it with a WebSocket that
speaks the same messages as the socket. `npm run typecheck` checks it with its own tsconfig (`src/web/tsconfig.json`).

To release: `npm version patch` (or `minor`), then `git push --follow-tags`. Pushing the tag runs
the [publish workflow](.github/workflows/publish.yml), which tests the build and publishes it to npm
with provenance through trusted publishing, so nothing is published from your machine.
It waits in the `npm-publish` environment until you approve the run in the Actions tab. Only that
approved job can publish, and it installs dependencies with `--ignore-scripts` so none of their
install scripts run while it can. It stages the release rather than publishing it: approve it with
2FA under Staged Packages on npmjs.com (or from the npm CLI) to make it public.

To report a security problem, see [SECURITY.md](SECURITY.md).
