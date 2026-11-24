package com.example.library;

/** Raised when a member already has a reservation waiting for the same book. */
public class DuplicateReservationException extends LibraryException {

    public DuplicateReservationException(String memberId, String bookId) {
        super("member " + memberId + " already has a reservation for book " + bookId);
    }
}
