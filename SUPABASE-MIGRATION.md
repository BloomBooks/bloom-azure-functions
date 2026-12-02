# ⚠️ This repo is being migrated to Supabase

These Azure Functions are being replaced, function by function, with Supabase Edge Functions in
[BloomBooks/bloom-core-supabase](https://github.com/BloomBooks/bloom-core-supabase).

The migration plan — inventory, prioritized order, Cloudflare routing notes, and per-function
cutover/rollback details — lives there:

**[bloom-core-supabase/FUNCTIONS-MIGRATION-PLAN.md](https://github.com/BloomBooks/bloom-core-supabase/blob/develop/FUNCTIONS-MIGRATION-PLAN.md)**

Status: `fs` and `social` (since 2026-12-02) have been migrated and serve production traffic
through a Cloudflare Worker; their code here no longer runs in production and stays only for
rollback. All other functions here are still live. Before changing a function in this repo, check the
plan to see whether it is about to move.
