package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class ReservationHoldAcceptanceTest {

    private static final LocalDate D0 = LocalDate.of(2024, 9, 2);
    private static final LocalDate R = D0.plusDays(5);

    private Catalog catalog;
    private SettableClock clock;
    private LoanService service;

    @BeforeEach
    void setUp() {
        catalog = new Catalog();
        catalog.addBook(new Book("b1", "Kindred", "Octavia E. Butler", "", 1979));
        catalog.addBook(new Book("b2", "Beloved", "Toni Morrison", "", 1987));
        catalog.addBook(new Book("b3", "Wolf Hall", "Hilary Mantel", "", 2009));
        catalog.addCopy("b1", "c1");
        catalog.addCopy("b2", "c2");
        catalog.addCopy("b2", "c3");
        catalog.addCopy("b3", "c4");
        MemberRegistry members = new MemberRegistry();
        for (String id : List.of("m1", "m2", "m3", "m4", "m5")) {
            members.register(new Member(id, "Member " + id, "", MembershipType.ADULT));
        }
        clock = new SettableClock(D0);
        service = new LoanService(catalog, members, new DueDatePolicy(LibraryCalendar.alwaysOpen()),
                new FineCalculator(new BigDecimal("0.10")), clock);
    }

    private List<String> queue(String bookId) {
        return service.reservationsFor(bookId).stream().map(Reservation::memberId).toList();
    }

    /** m1 borrows c1 on D0, the given members queue for b1, and c1 comes back on R. */
    private void returnC1WithQueue(String... waiting) {
        service.checkout("m1", "c1");
        for (String memberId : waiting) {
            service.reserve(memberId, "b1");
        }
        clock.set(R);
        service.returnCopy("c1");
    }

    @Test
    void reservingABookWithACopyOnTheShelfIsRefused() {
        assertThrows(ReservationNotAllowedException.class, () -> service.reserve("m2", "b1"));
        assertEquals(List.of(), queue("b1"));
    }

    @Test
    void reservingIsAllowedWhenEveryCopyIsOnLoanOrInRepair() {
        service.checkout("m1", "c2");
        catalog.sendToRepair("c3");

        Reservation reservation = service.reserve("m2", "b2");

        assertEquals("m2", reservation.memberId());
        assertEquals(List.of("m2"), queue("b2"));
    }

    @Test
    void memberWhoHasTheBookOnLoanCannotReserveIt() {
        service.checkout("m1", "c1");

        assertThrows(ReservationNotAllowedException.class, () -> service.reserve("m1", "b1"));
    }

    @Test
    void returnPutsTheCopyOnHoldForTheFirstInQueue() {
        returnC1WithQueue("m2", "m3");

        assertEquals(new Hold("c1", "b1", "m2", R.plusDays(3)), service.holdOn("c1").orElseThrow());
        assertEquals(CopyStatus.ON_HOLD, catalog.getCopy("c1").status());
        assertEquals(List.of("m3"), queue("b1"));
    }

    @Test
    void returnWithAnEmptyQueuePutsTheCopyBackOnTheShelf() {
        returnC1WithQueue();

        assertTrue(service.holdOn("c1").isEmpty());
        assertEquals(CopyStatus.AVAILABLE, catalog.getCopy("c1").status());
    }

    @Test
    void nobodyElseCanBorrowAHeldCopy() {
        returnC1WithQueue("m2", "m3");

        assertThrows(CopyUnavailableException.class, () -> service.checkout("m3", "c1"));
        assertThrows(CopyUnavailableException.class, () -> service.checkout("m4", "c1"));
        assertEquals("m2", service.holdOn("c1").orElseThrow().memberId());
    }

    @Test
    void holderCanBorrowOnTheLastDayOfTheHold() {
        returnC1WithQueue("m2", "m3");
        clock.set(R.plusDays(3));

        Loan loan = service.checkout("m2", "c1");

        assertEquals("m2", loan.memberId());
        assertEquals(CopyStatus.ON_LOAN, catalog.getCopy("c1").status());
        assertTrue(service.holdOn("c1").isEmpty());
        assertEquals(List.of(), service.holdsFor("m2"));
        assertEquals(List.of("m3"), queue("b1"));
    }

    @Test
    void expiredHoldPassesToTheNextMember() {
        returnC1WithQueue("m2", "m3");
        clock.set(R.plusDays(4));

        assertEquals(new Hold("c1", "b1", "m3", R.plusDays(6)), service.holdOn("c1").orElseThrow());
        assertEquals(List.of(), queue("b1"));
        assertEquals(List.of(), service.holdsFor("m2"));
        assertThrows(CopyUnavailableException.class, () -> service.checkout("m2", "c1"));
    }

    @Test
    void passedOnHoldsCountFromThePreviousExpiryNotFromToday() {
        returnC1WithQueue("m2", "m3", "m4");
        clock.set(R.plusDays(8));

        assertEquals(new Hold("c1", "b1", "m4", R.plusDays(9)), service.holdOn("c1").orElseThrow());
        assertEquals(CopyStatus.ON_HOLD, catalog.getCopy("c1").status());
    }

    @Test
    void expiredHoldWithNobodyWaitingFreesTheCopyForAnyone() {
        returnC1WithQueue("m2");
        clock.set(R.plusDays(4));

        Loan loan = service.checkout("m4", "c1");

        assertEquals("m4", loan.memberId());
        assertEquals(CopyStatus.ON_LOAN, catalog.getCopy("c1").status());
    }

    @Test
    void reservingSeesACopyFreedByExpiry() {
        returnC1WithQueue("m2");
        clock.set(R.plusDays(4));

        assertThrows(ReservationNotAllowedException.class, () -> service.reserve("m3", "b1"));
    }

    @Test
    void reservingIsAllowedWhileTheOnlyCopyIsHeldForSomeoneElse() {
        returnC1WithQueue("m2");

        service.reserve("m4", "b1");

        assertEquals(List.of("m4"), queue("b1"));
    }

    @Test
    void heldCopyIsNotAvailableInTheCatalog() {
        returnC1WithQueue("m2");

        assertEquals(List.of(), catalog.availableCopies("b1"));
    }

    @Test
    void eachReturnedCopyGoesToTheNextMemberInLine() {
        service.checkout("m1", "c2");
        service.checkout("m5", "c3");
        service.reserve("m2", "b2");
        service.reserve("m3", "b2");
        clock.set(R);

        service.returnCopy("c3");
        clock.set(R.plusDays(1));
        service.returnCopy("c2");

        assertEquals(new Hold("c3", "b2", "m2", R.plusDays(3)), service.holdOn("c3").orElseThrow());
        assertEquals(new Hold("c2", "b2", "m3", R.plusDays(4)), service.holdOn("c2").orElseThrow());
        assertEquals(List.of(), queue("b2"));
    }

    @Test
    void holdsForAMemberAreSortedByExpiryThenCopyId() {
        service.checkout("m1", "c1");
        service.checkout("m1", "c3");
        catalog.sendToRepair("c2");
        service.checkout("m1", "c4");
        service.reserve("m2", "b1");
        service.reserve("m2", "b2");
        service.reserve("m2", "b3");
        clock.set(R);
        service.returnCopy("c1");
        clock.set(R.plusDays(1));
        service.returnCopy("c4");
        service.returnCopy("c3");

        List<String> copies = service.holdsFor("m2").stream().map(Hold::copyId).toList();

        assertEquals(List.of("c1", "c3", "c4"), copies);
        assertEquals(List.of(), service.holdsFor("m3"));
    }

    @Test
    void unknownCopyOrMemberIsNotFound() {
        assertThrows(NotFoundException.class, () -> service.holdOn("c99"));
        assertThrows(NotFoundException.class, () -> service.holdsFor("ghost"));
    }

    private static final class SettableClock extends Clock {
        private Instant now;

        SettableClock(LocalDate date) {
            set(date);
        }

        void set(LocalDate date) {
            now = date.atStartOfDay(ZoneOffset.UTC).toInstant();
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            throw new UnsupportedOperationException();
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
