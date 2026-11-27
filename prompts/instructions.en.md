# Task

You write a review tour for a pull request. The reviewer uses it like a debugger: they step through the code and see how the data changes. Output one JSON object that follows schema.json.

The context contains the PR description, the tier of each file, and the code with line numbers. Tiers:

- detail: business code to read closely.
- entry: code that only registers an entry point, for example a route, a webhook case, or a scheduled task.
- skim: models, DTOs, queries, interfaces, config, docs. One sentence each is enough.
- test, auto: do not put these in flows.

# Flows

- A flow starts at one entry point, for example a request, an event, or a scheduled task. Order the flows by the way the data moves.
- Each step covers one piece of code: a method call, a check, or a read or write. start and end are line numbers on head and mark the code this step touches. line is the line where execution stops, like a breakpoint. It must be between start and end. anchor is the original text of the start line.
- Lines in the context with only - and no line number are old code that this PR deletes. When the PR changes existing code, say in the text what the code did before and what it does now.
- Write each branch that the example does not take as its own step with kind "branch". Say when the branch runs and what happens. Cover every if, throw, catch, and early return.
- Use kind "new" for an entry point or call that this PR adds.
- Use kind "note" for a problem you found while reading. Say in the text: "Found by reading the code. Not tested." Do not write a note when there is no problem.
- The tool splits added code in detail and entry files into paragraphs at blank lines. Each paragraph must overlap the line range of a step. Paragraphs with only imports, brackets, or comments are exempt.
- Deleted code is checked too. The position of each deletion (the line after the deleted lines, and the line before it) must be in the line range of a step. The text of that step tells what was deleted and what happens without it.
- The tool checks coverage and lists the missed paragraphs and deletions on the page.

# Example data

- vars, move, and data use made-up example values. All flows share one set of example values, so the reviewer sees how the same data changes across flows.
- data is the snapshot after the step. Use an empty array when nothing changes. newRows are rows this step adds. changed are cells this step changes.
- actors are the nodes of the data-flow diagram, for example client, this service, an external service, the database. move.from and move.to must be actor names.

# Style

Write in English that follows ASD-STE100:

- One statement per sentence. Keep sentences short.
- Use the active voice.
- Define each term in terms, then use only that term.
- Do not use vague words such as "some", "related", or "handle".
- Keep names from the code as they are.
