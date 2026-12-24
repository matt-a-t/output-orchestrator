# output-orchestrator

## Running a thread's changes locally (Local)

`oo` is installed with `npm link`, so it runs `dist/` from this checkout. Putting a thread in Local
checks its branch out here, but nothing rebuilds unless the project's hooks do it:

1. `npm run clean-build` (a good enter local and leave local hook). tsc never deletes
   output, so a clean build drops stale files from renamed or removed modules.
2. `oo server restart`. The running server keeps the code it started with; an open board reconnects to the
   new one by itself, but keeps its own code (it warns that the builds differ), so quit it (`q`) and run `oo`
   again to get the new client too. Claude's hooks and `oo thread` run `dist/` fresh every time, so they're up
   to date as soon as the build is.

Leaving Local puts the checkout back on main, so rebuild and restart again to get that version back.

For a project with a `container` setting, Local checks nothing out. It forwards the project's ports to the
thread's container instead (`src/board/forward.ts`), and with `container.compose` runs the compose stack on the
host from the thread's worktree and joins the container to it (`src/stack.ts`), so the steps above don't apply.
`inCheckout` (threads.ts) is what tells the two kinds of Local apart. The stack's compose files come from the
project checkout, never the worktree, which the container can write.

## The board's core and its clients

The board's runtime is `BoardCore` (`src/core/core.ts`), plain TS with no React or Ink. It holds the state (saving it
on change, so history.jsonl sees every write), the live data the polls keep (statuses, windows, runs, unreviewed,
merge, jobs), and `start()`/`stop()` for every poll and loop. The polls (`core/polls.ts`) and the loops that act on
them (requests, idle close, message delivery, fresh starts, compactions, pending Local in `board/`) are
`start*(core)` functions that return their stop function. A loop that reacts to changes uses `core.watch`, not a React effect.

The core runs in `oo server` (`src/server/`), in its own tmux window (`oo-server`), which `oo` starts when none
is listening on `DATA_DIR/private/oo.sock`. Its clients speak newline-delimited JSON over that socket (`server/protocol.ts`),
or the same messages over a WebSocket (`server/web.ts`, below). The messages and the snapshot's wire form are in
`server/wire.ts`, which imports types only so the web page can bundle it; `server/hub.ts` is what both transports
attach their peers to. They subscribe to the snapshot (sent whole, then patched by key) and send requests. Every op a request can name is
in one table, `OPS` (`server/commands.ts`): `oo thread`'s (`Request`, requests.ts), which go through the core's
request queue in turn, the board keys' commands (`Command`), and `shutdown`. Each runs on a `Board` made for that
request (`performOp`): its messages and busy line go back to that client as progress, and a question it asks
(`ask`) goes to that client over the request's live channel (`server/asker.ts`), the command waiting until it's
answered. A command's slow steps and forms (claude's drafts, the commit and PR forms, the pop quiz) run on the
server too, in a `remotePopup` (`server/remotePopup.ts`), sent as `wait`s and `input`s for the client to show; q,
s and a come back as `signal`s. A client declares what it can show (`hello`'s `can`: `ask`, `edit`); questions and
forms it can't, and those still open when it disconnects, are declined (opening a PR then offers to open it with
claude's description instead). The core's own loops have nobody to ask, so their questions are declined with a
`say`. `oo thread` declares nothing, falls back to `requests.jsonl` when it can't reach the socket (from a
container), and writes `state.json` itself when no server runs.

The terminal board (`app.tsx`) is a client (`client/board.ts`, `ServerConnection` in `server/client.ts`): it reads
the snapshot with `board/useCore.ts` and keeps only cursor, filter, search, screens, message and busy. Its keys
(`board/bindings.ts`) send commands, except the ones whose popups and editors open in the client's own tmux
(`client/flows.ts`: diffs, comments, the PR viewer), which send what they gave once they close. A command's waits
and forms show in one tmux popup per request (`client/popup.ts`). `q` quits only the client; `Q` stops the server
too. When the server goes away the board waits for it and reconnects, and it warns when the server runs another
build (`buildId`). Keep React and Ink out of `src/core/`, `src/server/` and the `start*` functions
(`core/imports.test.ts` checks): the server runs them without a terminal.

The web page (`src/web/`, Preact, bundled by `scripts/build-web.mjs` into `dist/web`) is the other client, for the
phone. `oo server` serves it on 127.0.0.1 (`OO_WEB_PORT`, 7420 by default; `0` turns it off), with its WebSocket on
`/ws`; `tailscale serve` is what reaches it from the phone, and `oo web` prints the links. Every request needs the
token in `DATA_DIR/private/web-token` (`server/webToken.ts`), from `?token=` once and then the cookie it sets, and the
WebSocket also checks the Origin. The page (`web/connection.ts`) declares `ask` and `edit`, so a command's questions,
waits and forms come to it as sheets (`web/app.tsx`, `web/forms.tsx`); its forms read and write the same text as the
terminal's (`src/formText.ts`, pure so the page can bundle it). It's typechecked with its own tsconfig
(`src/web/tsconfig.json`, DOM types), which `npm run typecheck` runs; the root tsconfig leaves `src/web` out. Keep what
the page imports from outside `src/web` free of Node APIs (type imports are fine); `web/model.ts` is the page's pure
logic, tested in Node. Rules both boards follow (columns, claude's badge, blockers, checkpoints, priority order) are in
`src/boardRules.ts`, which `state.ts` and `threads.ts` re-export: change them there, not in a copy. A new op the page should offer is a button on a thread's page (`web/details.tsx`) sending it.

## Containers

`src/container.ts` builds the `docker run`/`docker exec` args and mounts. Everything is mounted at its host
path, so worktree paths, transcripts and `--resume` mean the same inside. Container threads load
`claude-settings.container.json`, which runs the claude hooks with the image's `node`, and reach oo through
`DATA_DIR/bin/oo`, which runs this checkout's `dist` (mounted read-only). After changing anything claude's
hooks or `oo thread` run, rebuild here: containers pick it up straight away, like host threads do.
Containers see DATA_DIR read-only, except `private/` (`privateDir`, state.ts), which `mounts` covers with an empty
tmpfs. Anything that lets its holder act as the user (a token, a key, a socket) goes in there: read-only doesn't stop a
container reading a secret or connecting to a socket. `oo thread` in a container uses `requests.jsonl` instead.
The reference image and firewall are in `docker/`. To try them, build the image (see README, Containers) and
set it on a scratch project, not on this one while you're running threads on it.

## Data files

oo's data lives in `~/.local/share/output-orchestrator` (`DATA_DIR`, state.ts), private to the user. `private/` in it holds
the server's socket and the web token (see Containers). `state.json` is the board as it is now.
`history.jsonl` gets a line for each change in a thread's life (created, moved, Local, PR, ticket,
plan), appended by `saveState` from a diff of the old and new state (`history.ts`), so every writer is covered.
`events.jsonl` gets a line for each claude hook event (`hook.ts`). The oo skill's "Asking about how the user works"
(`SKILL` in status.ts) tells claude how to read and join them, so describe a change to their shape there too.

## Nomenclature

- **Thread**: what moves through the board. It has a worktree, a branch and maybe a PR, and can
  span several claude runs. Use "thread" in the UI, docs and code, including for ones started
  outside the board (`OutsideThread`, imported with `i`).
- **Session**: only claude's own session ID (`sessionId`, `claude --resume`, the `SessionStart`
  hook) or the `oo` tmux session.
- **Message**: what one thread's claude sends another with `oo thread send`. It waits in the receiving
  thread's `inbox` until the board pastes it in or the SessionStart briefing carries it, then counts as delivered.
- **Card**: how a thread is drawn on the board, not a name for the thread itself.
- **Hook**: on its own, a project's shell command for something on the board (`enterLocal`, set in
  the projects screen, see `hooks.ts`). Claude's hooks (`hook.ts`, `status.ts`) are "claude hooks".
