package com.example.library;

/** Raised when a book, copy, member or loan id does not exist. */
public class NotFoundException extends LibraryException {

    public NotFoundException(String kind, String id) {
        super(kind + " not found: " + id);
    }
}
