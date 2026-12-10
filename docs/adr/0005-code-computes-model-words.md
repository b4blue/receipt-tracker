# 0005: Code computes the numbers; the model only words them

**Status:** accepted

## Context
Language models are fluent but unreliable at arithmetic and can invent figures. A finance app
can't show a wrong total.

## Decision
- The assistant answers through tools (function calling) that query the user's own data on the
  server. Answers cite receipts as `[receipt:ID]`; IDs the tools never returned are removed.
- Monthly summaries: code computes totals and per-cent changes; the model gets the facts as JSON,
  is told never to calculate, and must return a strict JSON schema.
- Item categories: structured outputs with an enum, so only known categories come back.

## Consequences
Every number shown can be traced to a query or a computation that has a unit test. The model's
job is language: choosing what's notable and saying it clearly, in English or Serbian.
