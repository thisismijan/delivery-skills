package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Set;
import org.junit.jupiter.api.Test;

class LoanLimitsAndRenewalsAcceptanceTest {

    private static final LocalDate D0 = LocalDate.of(2024, 10, 1);
    private static final LocalDate FIRST_DUE = LocalDate.of(2024, 10, 22);

    private Catalog catalog;
    private MemberRegistry members;
    private SettableClock clock;
    private LoanService service;

    private void createService(LibraryCalendar calendar) {
        catalog = new Catalog();
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        catalog.addBook(new Book("b2", "Persuasion", "Jane Austen", "", 1817));
        catalog.addBook(new Book("b3", "Bleak House", "Charles Dickens", "", 1853));
        for (int i = 1; i <= 6; i++) {
            catalog.addCopy("b1", "c" + i);
        }
        catalog.addCopy("b2", "c7");
        catalog.addCopy("b2", "c8");
        catalog.addCopy("b3", "c-3");
        catalog.addCopy("b3", "c-10");
        catalog.addCopy("b3", "c-2");
        members = new MemberRegistry();
        members.register(new Member("a1", "Ada", "", MembershipType.ADULT));
        members.register(new Member("a2", "Bea", "", MembershipType.ADULT));
        members.register(new Member("a3", "Cal", "", MembershipType.ADULT));
        members.register(new Member("k1", "Kit", "", MembershipType.CHILD));
        members.register(new Member("s1", "Sam", "", MembershipType.STAFF));
        clock = new SettableClock(D0);
        service = new LoanService(catalog, members, new DueDatePolicy(calendar),
                new FineCalculator(new BigDecimal("0.20")), clock);
    }

    private void createService() {
        createService(LibraryCalendar.alwaysOpen());
    }

    private static RenewalRefusedException.Reason refusal(Runnable call) {
        return assertThrows(RenewalRefusedException.class, call::run).reason();
    }

    @Test
    void eachMembershipTypeHasALoanLimit() {
        assertEquals(5, MembershipType.ADULT.maxActiveLoans());
        assertEquals(3, MembershipType.CHILD.maxActiveLoans());
        assertEquals(10, MembershipType.STAFF.maxActiveLoans());
    }

    @Test
    void memberCannotGoOverTheirLimitUntilALoanIsReturned() {
        createService();
        service.checkout("k1", "c1");
        service.checkout("k1", "c2");
        service.checkout("k1", "c3");

        assertThrows(LoanLimitExceededException.class, () -> service.checkout("k1", "c4"));
        assertEquals(CopyStatus.AVAILABLE, catalog.getCopy("c4").status());

        service.returnCopy("c1");
        assertEquals("k1", service.checkout("k1", "c4").memberId());
    }

    @Test
    void limitIsCheckedBeforeCopyAvailability() {
        createService();
        service.checkout("k1", "c1");
        service.checkout("k1", "c2");
        service.checkout("k1", "c3");
        service.checkout("a1", "c7");

        assertThrows(LoanLimitExceededException.class, () -> service.checkout("k1", "c7"));
    }

    @Test
    void suspensionIsCheckedBeforeTheLimit() {
        createService();
        service.checkout("k1", "c1");
        service.checkout("k1", "c2");
        service.checkout("k1", "c3");
        members.suspend("k1");

        assertThrows(MemberSuspendedException.class, () -> service.checkout("k1", "c4"));
    }

    @Test
    void checkoutAnyLendsTheSmallestAvailableCopyId() {
        createService();

        assertEquals("c-10", service.checkoutAny("a1", "b3").copyId());
        assertEquals("c-2", service.checkoutAny("a2", "b3").copyId());
        assertEquals("c-3", service.checkoutAny("a3", "b3").copyId());
        assertThrows(CopyUnavailableException.class, () -> service.checkoutAny("s1", "b3"));
    }

    @Test
    void checkoutAnyRejectsUnknownBookOrMember() {
        createService();

        assertThrows(NotFoundException.class, () -> service.checkoutAny("a1", "b99"));
        assertThrows(NotFoundException.class, () -> service.checkoutAny("ghost", "b1"));
    }

    @Test
    void renewalExtendsFromTheCurrentDueDateNotFromToday() {
        createService();
        Loan loan = service.checkout("a1", "c1");
        assertEquals(0, loan.renewals());
        clock.set(D0.plusDays(10));

        Loan renewed = service.renew(loan.id());

        assertEquals(loan.id(), renewed.id());
        assertEquals(LocalDate.of(2024, 11, 12), renewed.dueOn());
        assertEquals(1, renewed.renewals());
        assertEquals(D0, renewed.borrowedOn());
        assertEquals(LocalDate.of(2024, 11, 12), service.findLoan(loan.id()).orElseThrow().dueOn());
    }

    @Test
    void renewedDueDateMovesPastClosedDays() {
        createService(LibraryCalendar.closedSundaysAnd(Set.of(LocalDate.of(2024, 11, 12))));
        Loan loan = service.checkout("a1", "c1");
        assertEquals(FIRST_DUE, loan.dueOn());

        assertEquals(LocalDate.of(2024, 11, 13), service.renew(loan.id()).dueOn());
    }

    @Test
    void aLoanCanBeRenewedAtMostTwice() {
        createService();
        Loan loan = service.checkout("a1", "c1");
        service.renew(loan.id());
        service.renew(loan.id());

        assertEquals(RenewalRefusedException.Reason.LIMIT_REACHED, refusal(() -> service.renew(loan.id())));
        Loan current = service.findLoan(loan.id()).orElseThrow();
        assertEquals(2, current.renewals());
        assertEquals(LocalDate.of(2024, 12, 3), current.dueOn());
    }

    @Test
    void reservedBookCannotBeRenewedByAnyone() {
        createService();
        Loan loan = service.checkout("a1", "c1");
        service.reserve("a2", "b1");

        assertEquals(RenewalRefusedException.Reason.BOOK_RESERVED, refusal(() -> service.renew(loan.id())));
        assertEquals(0, loan.renewals());
        assertEquals(FIRST_DUE, loan.dueOn());

        service.cancelReservation("a2", "b1");
        service.reserve("a1", "b1");
        assertEquals(RenewalRefusedException.Reason.BOOK_RESERVED, refusal(() -> service.renew(loan.id())));

        service.cancelReservation("a1", "b1");
        assertEquals(1, service.renew(loan.id()).renewals());
    }

    @Test
    void renewingOnTheDueDateIsAllowedButNotTheDayAfter() {
        createService();
        Loan onTime = service.checkout("a1", "c1");
        Loan late = service.checkout("a2", "c2");

        clock.set(FIRST_DUE);
        assertEquals(LocalDate.of(2024, 11, 12), service.renew(onTime.id()).dueOn());

        clock.set(FIRST_DUE.plusDays(1));
        assertEquals(RenewalRefusedException.Reason.OVERDUE, refusal(() -> service.renew(late.id())));
    }

    @Test
    void returnedOrUnknownLoansCannotBeRenewed() {
        createService();
        Loan loan = service.checkout("a1", "c1");
        service.returnCopy("c1");

        assertEquals(RenewalRefusedException.Reason.NOT_ACTIVE, refusal(() -> service.renew(loan.id())));
        assertThrows(NotFoundException.class, () -> service.renew("L-999"));
    }

    @Test
    void refusalReasonsAreCheckedInTheStatedOrder() {
        createService();
        Loan loan = service.checkout("a1", "c1");
        service.renew(loan.id());
        service.renew(loan.id());
        service.reserve("a2", "b1");

        clock.set(LocalDate.of(2024, 12, 3));
        assertEquals(RenewalRefusedException.Reason.LIMIT_REACHED, refusal(() -> service.renew(loan.id())));

        clock.set(LocalDate.of(2024, 12, 4));
        assertEquals(RenewalRefusedException.Reason.OVERDUE, refusal(() -> service.renew(loan.id())));

        service.returnCopy("c1");
        assertEquals(RenewalRefusedException.Reason.NOT_ACTIVE, refusal(() -> service.renew(loan.id())));
    }

    private static final class SettableClock extends Clock {
        private volatile Instant now;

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
