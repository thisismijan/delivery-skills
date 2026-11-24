package com.example.library;

import java.time.LocalDate;
import java.util.Objects;

/** A member waiting for a book. Reservations are per book, not per copy. */
public record Reservation(String memberId, String bookId, LocalDate placedOn) {

    public Reservation {
        Objects.requireNonNull(memberId, "memberId");
        Objects.requireNonNull(bookId, "bookId");
        Objects.requireNonNull(placedOn, "placedOn");
    }
}
