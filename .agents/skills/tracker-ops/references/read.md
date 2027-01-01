# Selected reads

Supply one JSON object. Read verbs need no approval. Use exact native IDs or Jira
keys and canonical configured project work-item or issue URLs. Select at most 20.

- `read` accepts `{"items":["QA-8"],"fields":["summary"],"comments":{"limit":5},"links":true}`.
  For a bounded search replace items with a WIQL predicate such as
  `"[System.State] = 'New'"` or a JQL filter in `query` and optional `limit` (1–20).
  The client supplies project scope. Use native field IDs (up to 32).
- Select comments by `{"ids":["72","73"]}` or use recent `limit`, exact `author`
  ID and `contains` text. Up to five pages are scanned. `history` accepts
  `{"offset":0,"limit":5}` for selected fields. Links expand one hop up to ten.
  `attachments:true` lists up to 20 names. An array of up to three attached native
  IDs reads selected small UTF-8 TXT, MD or JSON files.
- `fields` accepts `{"item":"QA-8","fields":["priority"]}` for edit metadata.
  Omit fields for discovery. For an existing native task, include
  `"task":true` to verify its type and expose supported task-only estimates/activity.
  Missing metadata never implies write permission.
- `cases` accepts `items` and optional `steps:true`. Use Azure Test Plans IDs,
  Xray keys or Zephyr Scale test keys. Without a Jira plugin use load-source for
  local cases. No plugin access is needed for ordinary tracker reads.

Check completeness, scope and revisions. Empty results with complete coverage
differ from missing access, unsupported content or truncated pages.
