package com.example.library;

import java.util.Objects;

/**
 * One physical, barcoded item of a {@link Book}. The id is the barcode printed on the spine.
 * Status changes go through {@link Catalog} and {@link LoanService}; outside code only reads it.
 */
public final class BookCopy {

    private final String id;
    private final String bookId;
    private CopyStatus status;

    BookCopy(String id, String bookId) {
        this.id = Objects.requireNonNull(id, "id");
        this.bookId = Objects.requireNonNull(bookId, "bookId");
        this.status = CopyStatus.AVAILABLE;
    }

    public String id() {
        return id;
    }

    public String bookId() {
        return bookId;
    }

    public CopyStatus status() {
        return status;
    }

    public boolean isAvailable() {
        return status == CopyStatus.AVAILABLE;
    }

    void setStatus(CopyStatus status) {
        this.status = Objects.requireNonNull(status, "status");
    }

    @Override
    public String toString() {
        return "BookCopy[" + id + " of " + bookId + ", " + status + "]";
    }
}
