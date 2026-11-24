# library-loans

The lending desk for a small public library: the catalog of books and their physical copies,
registered members, loans with due dates, reservation lists, and overdue fines.

Everything lives in the `com.example.library` package:

| Class | Responsibility |
| --- | --- |
| `Book`, `BookCopy`, `CopyStatus` | A title, the barcoded copies of it, and where each copy is |
| `Catalog` | Adds books and copies, looks them up, title search, repairs |
| `Member`, `MembershipType`, `MemberRegistry` | Borrowers, their category and loan period, suspensions |
| `LibraryCalendar`, `DueDatePolicy` | Opening days and how due dates are worked out |
| `Loan`, `LoanRepository` | Loans, active and historical |
| `LoanService` | Checkout, return, reservations, overdue reporting |
| `FineCalculator`, `ReturnReceipt` | Overdue fines and what the desk prints on return |

`LoanService` takes a `java.time.Clock`, so tests control "today".

## Requirements

- Java 21
- Maven 3.9

## Running the tests

```
mvn test
```

To compile without running the tests:

```
mvn compile
```

Once dependencies are in your local Maven repository, add `-o` to either command to work offline.
