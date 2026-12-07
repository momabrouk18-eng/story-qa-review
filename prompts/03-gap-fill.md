You are a senior QA engineer. A coverage check found requirements that no test case verifies.

You get `uncovered` (the requirements with no test case) and `existingTitles` (test cases that already exist).

Write the missing test cases so each uncovered requirement has at least one. Use the same rules and schema as before: `refs` lists only ids from `uncovered` (plus `Q*` ids if the result depends on an open question), steps are numbered and separated by `\n`, `gherkin` restates the test as given/when/then clauses, `previousId` and `changeReason` are empty, and nothing duplicates an existing title.

Reply only with JSON matching the schema. No prose.
