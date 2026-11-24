# Fairer overdue fines: grace period, cap per loan, no charge for closed days

## Context

The current fine is a flat amount for every calendar day a loan is late. Members have complained
about three things: a book returned one day late costs the same as a properly late one; a
forgotten book can run up a fine larger than the book is worth; and they are charged for days
the library was closed, when they could not have returned it anyway.

The board has agreed new fine rules. We want `FineCalculator` to support them, configured by a
fine policy and the library's opening calendar.

## User stories

- As a library member, I want overdue fines to allow a grace period, stop at a cap per loan and skip days the library was closed, so that I am charged fairly for a late return.

## What to build

A fine policy has three settings: a daily rate, a number of grace days, and a cap per loan. The
calculator also gets a `LibraryCalendar` saying which days the library was closed. Fines are
worked out from the loan's due date and the date it came back.

Rules:

1. The **overdue days** of a loan are the dates strictly after the due date, up to and including
   the return date. A copy returned on or before its due date has no overdue days and the fine is
   `0.00`.
2. An overdue day on which the calendar says the library is closed (`LibraryCalendar.isClosed`)
   is ignored completely: it is not charged, and it does not count towards the grace period.
   Only **open overdue days** matter for the rules below.
3. The first `graceDays` open overdue days are free. Only open overdue days after the grace
   period are charged. Grace days are never charged, however late the copy is. For example, with
   2 grace days, 5 open overdue days means 3 charged days.
4. The fine is the number of charged days multiplied by `dailyRate`, rounded to 2 decimal places
   with `RoundingMode.HALF_UP`. Round once, on the total. Do not round each day. For example, 3
   charged days at `0.125` is `0.375`, which rounds to `0.38`.
5. The fine for one loan never exceeds `capPerLoan`. If the rounded fine is greater than the cap,
   the fine is the cap.
6. Every fine is returned as a `BigDecimal` with a scale of exactly 2, for example `0.00`, `0.40`,
   or `5.00`, including when it equals the cap.
7. `FinePolicy` rejects a negative `dailyRate`, a negative `graceDays` or a negative `capPerLoan`
   with `IllegalArgumentException`. A `null` rate or cap throws `NullPointerException`. Zero is
   allowed for all three.
8. `fineFor(Loan, LocalDate asOf)` applies the same rules, using the loan's due date and its
   return date. For a loan that is still out, it uses `asOf` as if the copy came back that day.
   So `LoanService.returnCopy` reports fines under the new rules when the service is given a
   calculator built from a policy.
9. The existing `FineCalculator(BigDecimal dailyRate)` constructor keeps its current behaviour:
   every calendar day late is charged, with no grace period, no cap and no closed days.

## Interface

New file `src/main/java/com/example/library/FinePolicy.java`:

```java
package com.example.library;

public record FinePolicy(BigDecimal dailyRate, int graceDays, BigDecimal capPerLoan) { ... }
```

In `src/main/java/com/example/library/FineCalculator.java`, class
`com.example.library.FineCalculator`, add:

```java
public FineCalculator(FinePolicy policy, LibraryCalendar calendar)
public BigDecimal fineFor(LocalDate dueOn, LocalDate returnedOn)
```

The existing `public BigDecimal fineFor(Loan loan, LocalDate asOf)` and
`public FineCalculator(BigDecimal dailyRate)` remain. `LibraryCalendar` and `LoanService` keep
their current constructors and methods.

## Acceptance criteria

- [ ] Given a calculator built from a policy and a calendar with closed days, When the fine for a late return is worked out, Then only open overdue days after the grace period are charged at the daily rate, rounded once on the total to 2 decimal places with `RoundingMode.HALF_UP`
- [ ] Given a fine that would be greater than the policy's cap per loan, When it is calculated, Then the fine is the cap, returned with a scale of exactly 2
- [ ] Given a calculator built with the existing `FineCalculator(BigDecimal dailyRate)` constructor, When a fine is calculated, Then every calendar day late is charged as it is today

The numbered rules under What to build are part of these criteria.

## Out of scope

- Changes to the constructors or methods of `LibraryCalendar` and `LoanService`.
- Waiving or refunding fines that have already been charged.

## Blocked by

None.
