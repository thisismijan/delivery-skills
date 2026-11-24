# Search tasks with a query string

## Context

The search box in the web client only does a plain substring match on titles.
People want to type the kind of query they use in other trackers, for example

```
status:done assignee:alice tag:urgent -tag:blocked "exact phrase"
```

and get the matching tasks back. `filterTasks` takes a criteria object and
cannot express negation, phrases, or "either of these tags", so this needs a
small query language with a parser and a matcher of its own.

## User stories

- As a board user, I want to search tasks with a query string that supports fields, negation, and quoted phrases, so that I can find the tasks I mean with the same kind of query I use in other trackers.

## What to build

A new module, `src/query.ts`, parses a query string into a list of terms and
matches tasks against it. Invalid queries are rejected with a
`QuerySyntaxError` rather than quietly matching something unexpected.

**Terms**

A query is a sequence of terms separated by whitespace (one or more spaces,
tabs, or newlines). Leading and trailing whitespace is ignored. Terms are kept
in the order they appear.

- **Negation.** A term that starts with `-` is negated, and the `-` is not part
  of the term. A `-` that is not at the start of a term is an ordinary
  character, so `follow-up` is the text term `follow-up`.
- **Field terms** look like `key:value`. The key is the part before the first
  `:`, and it is a field key when, ignoring case, it is one of `status`,
  `assignee`, `tag`, or `priority`. The value is everything after that first
  `:`.
- **Unknown keys.** A word that contains `:` but whose key is not one of those
  four (for example `due:friday` or `3:1`) is not an error: the whole word,
  colon included, is a text term.
- **Text terms** are any other word.
- **Quotes.** A double quote at the start of a term (after an optional `-`)
  begins a quoted phrase that runs to the next double quote, whitespace
  included. The phrase is a text term, even if it looks like a field term
  (`"status:done"` is text). A field value may also be quoted
  (`tag:"urgent"`); the quotes are removed. A double quote anywhere else is an
  ordinary character.

**Values**

- Field keys and field values are case-insensitive. The parser stores field
  keys and field values in lower case.
- A leading `@` on an `assignee` value and a leading `#` on a `tag` value are
  ignored, so `assignee:@alice` is the same as `assignee:alice`.
- A `priority` value must be one of `low`, `medium`, `high`, `urgent`.
- Text term values are stored exactly as typed (case kept, quotes removed).

**Matching**

- `status:x` matches a task whose column id is `x`.
- `assignee:x` matches a task that has `x` among its assignees, and `tag:x` a
  task that has `x` among its tags. These are whole-value comparisons, not
  substrings: `assignee:ali` does not match a task assigned to `alice`.
- `priority:x` matches a task whose priority is `x`.
- A text term matches a task whose title contains it or whose description
  contains it, ignoring case. The title and the description are checked
  separately, so a phrase never matches by running from the end of the title
  into the description.
- A negated term matches a task exactly when the same term without the `-`
  would not.

**Combining terms**

- Positive field terms that share a key are alternatives: a task satisfies the
  group when it matches any one of them. `tag:bug tag:ux` finds tasks tagged
  `bug` or `ux`.
- Groups of different keys must all be satisfied: `assignee:alice tag:bug`
  needs both.
- Every positive text term must match.
- Every negated term must match (that is, the task must not match the term
  without its `-`). Negated terms are never grouped as alternatives.
- A query with no terms (an empty or whitespace-only string) matches every
  task.

**Errors**

`parseQuery` throws `QuerySyntaxError` for each of the following, and
`searchTasks` throws it instead of returning any results:

1. a quote that is never closed;
2. a closing quote followed directly by a character other than whitespace
   (`"abc"def`);
3. an empty quoted phrase (`""`);
4. a field term with an empty value (`tag:`, `tag:""`, or a value that is
   empty once a leading `@` or `#` is ignored, such as `tag:#`);
5. a term that is only `-` (a `-` followed by whitespace or the end of the
   query, as in `-` or `a - b`);
6. a `priority` value that is not one of the four priorities.

Rules:

1. `parseQuery` returns the terms in order, with `kind`, `key`, `value`, and
   `negated` as described under Terms and Values.
2. `searchTasks(tasks, query)` returns the tasks that match, in the order they
   were given.
3. The empty query matches every task.
4. Field keys and values ignore case; text terms ignore case when matching.
5. Quoted phrases match as a single text term with their inner whitespace.
6. Unknown keys and quoted field-like words are text terms.
7. Same-key positive field terms are alternatives; everything else must hold.
8. Each of the six error cases throws `QuerySyntaxError`.

## Interface

In `src/query.ts`:

```ts
export type QueryFieldKey = "status" | "assignee" | "tag" | "priority";

export type QueryTerm =
  | { kind: "field"; key: QueryFieldKey; value: string; negated: boolean }
  | { kind: "text"; value: string; negated: boolean };

export interface Query {
  terms: QueryTerm[];
}

export class QuerySyntaxError extends TaskboardError {}

export function parseQuery(input: string): Query;
export function matchesQuery(task: Task, query: Query): boolean;
export function searchTasks(tasks: readonly Task[], input: string): Task[];
```

`TaskboardError` is the existing base class in `src/errors.ts` and `Task` is
the existing type in `src/task.ts`. `src/index.ts` re-exports `src/query.ts`.

## Acceptance criteria

- [ ] Given a query mixing field, negated, unknown-key, and quoted terms, When `parseQuery` runs, Then it returns the terms in order with the `kind`, `key`, `value`, and `negated` described under Terms and Values
- [ ] Given a list of tasks and a query, When `searchTasks` runs, Then it returns the matching tasks in their given order, treating same-key positive field terms as alternatives and requiring everything else
- [ ] Given a query with any of the six listed syntax errors, When it is parsed or searched, Then `QuerySyntaxError` is thrown and no results are returned

The numbered rules under What to build are part of these criteria.

## Out of scope

- Changing `filterTasks` or its criteria object.
- Boolean operators or grouping beyond the rules for combining terms.

## Blocked by

None.
