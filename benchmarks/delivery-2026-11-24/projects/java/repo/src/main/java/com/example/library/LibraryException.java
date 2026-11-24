package com.example.library;

/**
 * Base type for every business-rule failure raised by the lending desk.
 * Callers that only need to report "the request was refused" can catch this.
 */
public class LibraryException extends RuntimeException {

    public LibraryException(String message) {
        super(message);
    }
}
