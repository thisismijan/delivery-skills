package com.example.library;

import java.util.Objects;

/**
 * A title held by the library. Physical items on the shelf are {@link BookCopy} instances
 * that point back at a book by its id.
 */
public record Book(String id, String title, String author, String isbn, int publicationYear) {

    public Book {
        id = requireText(id, "id");
        title = requireText(title, "title");
        author = requireText(author, "author");
        isbn = isbn == null ? "" : isbn.trim();
        if (publicationYear < 0) {
            throw new IllegalArgumentException("publicationYear must not be negative");
        }
    }

    private static String requireText(String value, String field) {
        Objects.requireNonNull(value, field);
        String trimmed = value.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException(field + " must not be blank");
        }
        return trimmed;
    }
}
