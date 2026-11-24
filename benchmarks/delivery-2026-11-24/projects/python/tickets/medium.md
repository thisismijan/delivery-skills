# Discount codes on invoices

## Context

We run the occasional promotion ("10% off your first project") and give
fixed credits to returning clients ("50 off for the referral"). Today we
fake these with negative-looking line items, which breaks the tax figures
and confuses clients. We want proper discount codes on an invoice, with one
clear set of rules for how they combine, so the totals are right and the
same every time.

## User stories

- As a bookkeeper running promotions, I want to apply percentage and fixed discount codes to an invoice, so that its tax and totals come out right without fake negative line items.

## What to build

There are two kinds of discount code: a percentage off, and a fixed amount
off. An invoice can carry at most one percentage code, and any number of
fixed codes. Discounts come off the subtotal before tax is worked out, so a
client pays tax only on what they are actually charged. A discount can never
make an invoice cost less than nothing.

Discounts follow the same editing rule as lines: once an invoice has a
payment recorded, or has been voided, its discounts can no longer change.

Rules:

1. A `PercentageDiscount` takes a code and a percent. The percent must be
   greater than 0 and at most 100; otherwise constructing it raises
   `DiscountError`. A `FixedDiscount` takes a code and a `Money` amount,
   which must be greater than zero; otherwise constructing it raises
   `DiscountError`. A code that is empty or only whitespace raises
   `DiscountError` for either kind.
2. `invoice.apply_discount(discount)` adds the discount to the invoice.
   `invoice.discounts` lists the applied discounts in the order they were
   applied.
3. Codes are compared ignoring upper/lower case, across both kinds. Applying
   a discount whose code is already on the invoice raises `DiscountError`.
4. Applying a second `PercentageDiscount` raises `DiscountError`, whatever
   its code.
5. Applying a `FixedDiscount` whose currency differs from the invoice's
   raises `CurrencyMismatchError`.
6. Applying or removing a discount on an invoice that has a payment
   recorded, or is void, raises `InvoiceStateError`.
7. Whenever `apply_discount` or `remove_discount` raises, the invoice is
   left exactly as it was.
8. `invoice.remove_discount(code)` removes the discount with that code
   (compared ignoring case). If no applied discount has that code it raises
   `DiscountError`.
9. `invoice.discount_total()` is worked out like this:
   - the percentage part is `subtotal × percent / 100`, rounded half-up to
     cents. It is always taken from the full subtotal, never from what is
     left after fixed discounts;
   - the fixed part is the sum of all fixed discount amounts;
   - the discount total is the percentage part plus the fixed part, but
     never more than the subtotal.
   With no discounts it is zero in the invoice's currency.
10. `invoice.subtotal()` is unchanged: the sum of line net amounts, before
    any discount.
11. `invoice.tax_total()` is the sum of the line taxes (as today) multiplied
    by `(subtotal − discount_total) / subtotal`, rounded half-up to cents.
    When the subtotal is zero the tax total is zero. With no discounts this
    gives exactly today's tax total.
12. `invoice.total()` is `subtotal − discount_total + tax_total`, so it is
    never below zero. `balance_due()` and the invoice status follow the
    discounted total.

## Interface

In `ledgerlite/errors.py`:

```python
class DiscountError(LedgerError): ...
```

In `ledgerlite/invoice.py`:

```python
@dataclass(frozen=True)
class PercentageDiscount:
    code: str
    percent: Decimal

@dataclass(frozen=True)
class FixedDiscount:
    code: str
    amount: Money

class Invoice:
    def apply_discount(self, discount: PercentageDiscount | FixedDiscount) -> None: ...
    def remove_discount(self, code: str) -> None: ...
    @property
    def discounts(self) -> tuple[PercentageDiscount | FixedDiscount, ...]: ...
    def discount_total(self) -> Money: ...
    # subtotal(), tax_total(), total(), balance_due() keep their signatures
```

`PercentageDiscount` and `FixedDiscount` are constructed with keyword or
positional arguments in the order shown.

## Acceptance criteria

- [ ] Given an open invoice with lines, When one percentage code and some fixed codes are applied, Then `discount_total` is the percentage of the full subtotal plus the fixed amounts, capped at the subtotal
- [ ] Given a discounted invoice, When its tax and total are worked out, Then tax is scaled to the discounted subtotal and the total is never below zero
- [ ] Given a duplicate code, a second percentage code, a currency mismatch, or a paid or void invoice, When a discount is applied or removed, Then the stated error is raised and the invoice is left exactly as it was

The numbered rules under What to build are part of these criteria.

## Out of scope

- Discounts on individual lines rather than on the whole invoice.
- More than one percentage code on an invoice.

## Blocked by

None.
