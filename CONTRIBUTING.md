# Contributing

1. **Never store a secret.** Anything that writes memory text goes through `findSecret` first. Add a test for
   every new pattern, and one proving ordinary text (paths, URLs, commit hashes) still passes.
2. **Memories are data.** Tool results keep the framing that says memories are notes, not instructions, and show
   each memory's source.
3. **Nothing is lost silently.** Deletes go to the bin; a memory replaced by a similar one leaves its old wording
   there too.
4. **Bounded context.** `get_context` stays within `CONTEXT_BUDGET` whatever the store size.
5. **Tests first.** `npm test` and `npm run typecheck` must pass; MCP changes also need the stdio session
   (`node test/e2e/stdio.mjs`) to pass.

## Adding a tool to "Connect a tool"

Add an entry to `TOOLS` in `web/src/pages/Connect.tsx` with the config file location and the snippet, using
only the format that tool documents.
