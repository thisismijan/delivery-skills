package com.example.library;

/** Raised when a copy cannot be lent because it is not on the shelf. */
public class CopyUnavailableException extends LibraryException {

    public CopyUnavailableException(String copyId, CopyStatus status) {
        super("copy " + copyId + " is not available (" + status + ")");
    }

    public CopyUnavailableException(String message) {
        super(message);
    }
}
