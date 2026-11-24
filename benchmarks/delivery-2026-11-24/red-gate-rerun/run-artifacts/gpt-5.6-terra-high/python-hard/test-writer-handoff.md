**Files changed:** tests/test_fx.py, tests/test_reports.py

**Scaffold:** src/ledgerlite/errors.py: MissingRateError; src/ledgerlite/fx.py: RateTable; src/ledgerlite/reports.py: CustomerRevenue, MonthlyRevenueReport, monthly_revenue.

**Scenarios covered:** Earlier rates apply and later rates are excluded.
**Scenarios covered:** Missing rates expose the requested currency and date.
**Scenarios covered:** Converted money is rounded half-up to cents.
**Scenarios covered:** Invalid rate-table inputs raise ValueError and same-date rates replace prior values.
**Scenarios covered:** Monthly revenue converts independently, groups by customer, and orders tied totals by customer id.
**Scenarios covered:** Payments outside the requested month do not require rates or affect the report.
**Scenarios covered:** Empty months return empty rows and a zero base-currency total.
**Scenarios covered:** An in-month payment without a rate raises MissingRateError.
**Scenarios covered:** Months outside one through twelve raise ValueError.

**Reused:** Existing Ledger fixture, Customer, LineItem, Money, and currency helpers.

**Skipped:** none

**Decisions:** The tie-order case uses equal converted totals for two customer ids because the contract specifies customer-id ordering for ties.

**Not checked:** The test command has not been run by this role.

**Residual risks:** The report tests cover only the public in-memory Ledger seam.
