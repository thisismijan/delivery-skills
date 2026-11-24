package com.example.library;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.Optional;

/**
 * The lending desk: checks copies out to members, takes them back, and keeps the reservation
 * lists. "Today" always comes from the injected clock.
 *
 * <p>Loan ids are {@code L-1}, {@code L-2}, ... in the order loans are made.
 */
public class LoanService {

    static final Comparator<Loan> BY_DUE_DATE =
            Comparator.comparing(Loan::dueOn).thenComparingLong(LoanService::loanNumber);

    private final Catalog catalog;
    private final MemberRegistry members;
    private final DueDatePolicy dueDates;
    private final FineCalculator fines;
    private final Clock clock;
    private final LoanRepository loans = new LoanRepository();
    private final ReservationQueue reservations = new ReservationQueue();
    private long lastLoanNumber;

    public LoanService(Catalog catalog, MemberRegistry members, DueDatePolicy dueDates,
                       FineCalculator fines, Clock clock) {
        this.catalog = Objects.requireNonNull(catalog, "catalog");
        this.members = Objects.requireNonNull(members, "members");
        this.dueDates = Objects.requireNonNull(dueDates, "dueDates");
        this.fines = Objects.requireNonNull(fines, "fines");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    public LocalDate today() {
        return LocalDate.now(clock);
    }

    /**
     * Lends a copy to a member, due according to the member's loan period.
     *
     * @throws NotFoundException if the member or the copy does not exist
     * @throws MemberSuspendedException if the member is suspended
     * @throws CopyUnavailableException if the copy is not on the shelf
     */
    public Loan checkout(String memberId, String copyId) {
        Member member = members.get(memberId);
        BookCopy copy = catalog.getCopy(copyId);
        if (members.isSuspended(memberId)) {
            throw new MemberSuspendedException(memberId);
        }
        if (!copy.isAvailable()) {
            throw new CopyUnavailableException(copyId, copy.status());
        }
        LocalDate today = today();
        Loan loan = new Loan(nextLoanId(), copy.id(), copy.bookId(), member.id(), today,
                dueDates.dueDate(member.type(), today));
        loans.save(loan);
        catalog.markOnLoan(copy);
        return loan;
    }

    /**
     * Takes a copy back, closes its loan as of today and works out any fine.
     *
     * @throws NotFoundException if the copy does not exist or is not on loan
     */
    public ReturnReceipt returnCopy(String copyId) {
        BookCopy copy = catalog.getCopy(copyId);
        Loan loan = loans.findActiveByCopy(copyId)
                .orElseThrow(() -> new NotFoundException("active loan for copy", copyId));
        LocalDate today = today();
        loan.markReturned(today);
        catalog.markReturned(copy);
        return new ReturnReceipt(loan, fines.fineFor(loan, today));
    }

    public Optional<Loan> findLoan(String loanId) {
        return loans.findById(loanId);
    }

    public Optional<Loan> activeLoanFor(String copyId) {
        return loans.findActiveByCopy(copyId);
    }

    /** The member's loans that are still out, soonest due first. */
    public List<Loan> activeLoans(String memberId) {
        members.get(memberId);
        return loans.findActiveByMember(memberId).stream().sorted(BY_DUE_DATE).toList();
    }

    /** Every loan the member has ever had, oldest first. */
    public List<Loan> loanHistory(String memberId) {
        members.get(memberId);
        return loans.findByMember(memberId);
    }

    /** Loans still out whose due date has passed, most overdue first. */
    public List<Loan> overdueLoans() {
        LocalDate today = today();
        return loans.findActive().stream()
                .filter(l -> l.isOverdue(today))
                .sorted(BY_DUE_DATE)
                .toList();
    }

    /** What the member would owe today if every overdue copy they hold came back now. */
    public BigDecimal outstandingFines(String memberId) {
        LocalDate today = today();
        return activeLoans(memberId).stream()
                .map(l -> fines.fineFor(l, today))
                .reduce(new BigDecimal("0.00"), BigDecimal::add);
    }

    /**
     * Puts the member at the end of the book's waiting list.
     *
     * @throws NotFoundException if the member or the book does not exist
     * @throws DuplicateReservationException if the member is already waiting for the book
     */
    public Reservation reserve(String memberId, String bookId) {
        members.get(memberId);
        catalog.getBook(bookId);
        Reservation reservation = new Reservation(memberId, bookId, today());
        reservations.add(reservation);
        return reservation;
    }

    public boolean cancelReservation(String memberId, String bookId) {
        return reservations.cancel(memberId, bookId);
    }

    /** The book's waiting list, first in line first. */
    public List<Reservation> reservationsFor(String bookId) {
        catalog.getBook(bookId);
        return reservations.queueFor(bookId);
    }

    private String nextLoanId() {
        lastLoanNumber++;
        return "L-" + lastLoanNumber;
    }

    static long loanNumber(Loan loan) {
        return Long.parseLong(loan.id().substring(2));
    }
}
