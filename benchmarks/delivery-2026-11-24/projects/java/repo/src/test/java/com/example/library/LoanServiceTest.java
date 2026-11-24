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

class LoanServiceTest {

    private static final LocalDate START = LocalDate.of(2024, 4, 1);

    private Catalog catalog;
    private MemberRegistry members;
    private MutableClock clock;
    private LoanService service;

    @BeforeEach
    void setUp() {
        catalog = new Catalog();
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        catalog.addBook(new Book("b2", "Persuasion", "Jane Austen", "", 1817));
        catalog.addCopy("b1", "c1");
        catalog.addCopy("b1", "c2");
        catalog.addCopy("b2", "c3");

        members = new MemberRegistry();
        members.register(new Member("m1", "Ada", "ada@example.com", MembershipType.ADULT));
        members.register(new Member("m2", "Kit", "", MembershipType.CHILD));

        clock = new MutableClock(START);
        service = new LoanService(catalog, members, new DueDatePolicy(LibraryCalendar.alwaysOpen()),
                new FineCalculator(new BigDecimal("0.20")), clock);
    }

    @Test
    void checkoutLendsTheCopyUntilTheDueDate() {
        Loan loan = service.checkout("m2", "c1");

        assertEquals("L-1", loan.id());
        assertEquals("b1", loan.bookId());
        assertEquals(START, loan.borrowedOn());
        assertEquals(START.plusDays(14), loan.dueOn());
        assertEquals(CopyStatus.ON_LOAN, catalog.getCopy("c1").status());
        assertEquals(loan, service.activeLoanFor("c1").orElseThrow());
    }

    @Test
    void loanIdsFollowCreationOrder() {
        assertEquals("L-1", service.checkout("m1", "c1").id());
        assertEquals("L-2", service.checkout("m1", "c2").id());
        assertEquals("L-3", service.checkout("m2", "c3").id());
    }

    @Test
    void cannotBorrowACopyThatIsAlreadyOut() {
        service.checkout("m1", "c1");

        assertThrows(CopyUnavailableException.class, () -> service.checkout("m2", "c1"));
    }

    @Test
    void suspendedMemberCannotBorrow() {
        members.suspend("m1");

        assertThrows(MemberSuspendedException.class, () -> service.checkout("m1", "c1"));
        assertEquals(CopyStatus.AVAILABLE, catalog.getCopy("c1").status());
    }

    @Test
    void unknownMemberOrCopyIsNotFound() {
        assertThrows(NotFoundException.class, () -> service.checkout("ghost", "c1"));
        assertThrows(NotFoundException.class, () -> service.checkout("m1", "c99"));
    }

    @Test
    void lateReturnClosesTheLoanAndChargesAFine() {
        Loan loan = service.checkout("m1", "c1");
        clock.setDate(loan.dueOn().plusDays(4));

        ReturnReceipt receipt = service.returnCopy("c1");

        assertFalse(receipt.loan().isActive());
        assertEquals(loan.dueOn().plusDays(4), receipt.loan().returnedOn().orElseThrow());
        assertEquals(new BigDecimal("0.80"), receipt.fine());
        assertTrue(receipt.hasFine());
        assertEquals(CopyStatus.AVAILABLE, catalog.getCopy("c1").status());
        assertTrue(service.activeLoanFor("c1").isEmpty());
    }

    @Test
    void returningACopyThatIsNotOutFails() {
        assertThrows(NotFoundException.class, () -> service.returnCopy("c1"));
    }

    @Test
    void activeLoansAreSortedByDueDate() {
        service.checkout("m1", "c1");
        clock.advanceDays(1);
        service.checkout("m2", "c3");
        service.checkout("m1", "c2");

        assertEquals(List.of("L-1", "L-3"), service.activeLoans("m1").stream().map(Loan::id).toList());
        assertEquals(3, service.loanHistory("m1").size() + service.loanHistory("m2").size());
    }

    @Test
    void overdueLoansAndOutstandingFines() {
        service.checkout("m2", "c1");
        service.checkout("m1", "c3");
        clock.setDate(START.plusDays(16));

        assertEquals(List.of("L-1"), service.overdueLoans().stream().map(Loan::id).toList());
        assertEquals(new BigDecimal("0.40"), service.outstandingFines("m2"));
        assertEquals(new BigDecimal("0.00"), service.outstandingFines("m1"));
    }
}
