# Find books by author in the catalog

## Context

Desk staff are often asked what we have by Terry Pratchett. Today they can only search by
title, so they scroll through the whole catalog. We want the catalog to answer that question
directly, with a predictable order so the list reads the same every time.

## User stories

- As a desk staff member, I want to look up every catalogued book by an author's name, so that I can answer requests for an author's books without scrolling through the whole catalog.

## What to build

The catalog gets a lookup by author. It returns every catalogued book whose author is the given
name, regardless of how either is capitalised, sorted the same way the rest of the catalog sorts
lists: by title ignoring case, with ties broken by book id.

Rules:

1. `findByAuthor` returns every book whose `author` equals the given name when both are compared
   ignoring case. Leading and trailing spaces in the given name are ignored.
2. The match is on the whole author name. A part of a name does not match: `"Le Guin"` does not
   find books by `"Ursula K. Le Guin"`.
3. Results are sorted by title compared ignoring case. Books whose titles are equal ignoring case
   are ordered by book id, using plain `String` ordering.
4. An author with no books gives an empty list, not an error.
5. A `null`, empty or all-whitespace name throws `IllegalArgumentException`.
6. The catalog is not changed by the lookup.

## Interface

In `src/main/java/com/example/library/Catalog.java`, class `com.example.library.Catalog`, add:

```java
public List<Book> findByAuthor(String author)
```

`Book` (`com.example.library.Book`) is unchanged; its author is `Book.author()`.

## Acceptance criteria

- [ ] Given a catalog holding books by an author, When `findByAuthor` is called with that author's whole name in any capitalisation, Then every book by that author is returned, sorted by title ignoring case and then by book id
- [ ] Given an author with no catalogued books, When `findByAuthor` is called with that name, Then an empty list is returned and the catalog is unchanged
- [ ] Given a `null`, empty or all-whitespace name, When `findByAuthor` is called, Then it throws `IllegalArgumentException`

The numbered rules under What to build are part of these criteria.

## Out of scope

- Matching on part of an author's name, or any fuzzy matching.
- Changes to the `Book` record or to the existing title search.

## Blocked by

None.
