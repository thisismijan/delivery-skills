package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class ReservationTest {

    private static final LocalDate TODAY = LocalDate.of(2024, 6, 3);

    private LoanService service;

    @BeforeEach
    void setUp() {
        Catalog catalog = new Catalog();
        catalog.addBook(new Book("b1", "Small Gods", "Terry Pratchett", "", 1992));
        catalog.addCopy("b1", "c1");
        MemberRegistry members = new MemberRegistry();
        members.register(new Member("m1", "Ada", "", MembershipType.ADULT));
        members.register(new Member("m2", "Kit", "", MembershipType.CHILD));
        members.register(new Member("m3", "Sam", "", MembershipType.STAFF));
        members.register(new Member("m4", "Lee", "", MembershipType.ADULT));
        service = new LoanService(catalog, members, new DueDatePolicy(LibraryCalendar.alwaysOpen()),
                new FineCalculator(new BigDecimal("0.20")), new MutableClock(TODAY));
        service.checkout("m4", "c1");
    }

    @Test
    void queueIsFirstComeFirstServed() {
        service.reserve("m2", "b1");
        service.reserve("m1", "b1");
        service.reserve("m3", "b1");

        List<Reservation> queue = service.reservationsFor("b1");
        assertEquals(List.of("m2", "m1", "m3"), queue.stream().map(Reservation::memberId).toList());
        assertEquals(TODAY, queue.get(0).placedOn());
    }

    @Test
    void memberCannotReserveTheSameBookTwice() {
        service.reserve("m1", "b1");

        assertThrows(DuplicateReservationException.class, () -> service.reserve("m1", "b1"));
    }

    @Test
    void cancellingRemovesOnlyThatMember() {
        service.reserve("m1", "b1");
        service.reserve("m2", "b1");

        assertTrue(service.cancelReservation("m1", "b1"));
        assertFalse(service.cancelReservation("m1", "b1"));
        assertEquals(List.of("m2"), service.reservationsFor("b1").stream().map(Reservation::memberId).toList());
    }

    @Test
    void reservingAnUnknownBookFails() {
        assertThrows(NotFoundException.class, () -> service.reserve("m1", "b9"));
    }
}
