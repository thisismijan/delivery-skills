package com.example.library;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * First-come, first-served waiting lists, one per book. Staff use the list to contact members
 * when a copy comes back.
 */
public class ReservationQueue {

    private final Map<String, Deque<Reservation>> queues = new HashMap<>();

    /**
     * Appends a reservation to the end of its book's queue.
     *
     * @throws DuplicateReservationException if the member is already waiting for that book
     */
    public void add(Reservation reservation) {
        Deque<Reservation> queue = queues.computeIfAbsent(reservation.bookId(), k -> new ArrayDeque<>());
        boolean duplicate = queue.stream().anyMatch(r -> r.memberId().equals(reservation.memberId()));
        if (duplicate) {
            throw new DuplicateReservationException(reservation.memberId(), reservation.bookId());
        }
        queue.addLast(reservation);
    }

    /** Removes the member's reservation for the book. Returns false if there was none. */
    public boolean cancel(String memberId, String bookId) {
        Deque<Reservation> queue = queues.get(bookId);
        if (queue == null) {
            return false;
        }
        return queue.removeIf(r -> r.memberId().equals(memberId));
    }

    /** The book's queue, first in line first. */
    public List<Reservation> queueFor(String bookId) {
        Deque<Reservation> queue = queues.get(bookId);
        return queue == null ? List.of() : List.copyOf(queue);
    }

    public boolean hasReservations(String bookId) {
        Deque<Reservation> queue = queues.get(bookId);
        return queue != null && !queue.isEmpty();
    }

    /** The member at the front of the book's queue, without removing them. */
    public Optional<Reservation> peek(String bookId) {
        Deque<Reservation> queue = queues.get(bookId);
        return queue == null ? Optional.empty() : Optional.ofNullable(queue.peekFirst());
    }

    /** Removes and returns the member at the front of the book's queue. */
    public Optional<Reservation> poll(String bookId) {
        Deque<Reservation> queue = queues.get(bookId);
        return queue == null ? Optional.empty() : Optional.ofNullable(queue.pollFirst());
    }
}
