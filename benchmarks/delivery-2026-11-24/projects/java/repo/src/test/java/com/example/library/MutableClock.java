package com.example.library;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** A clock tests can move forward a day at a time. */
final class MutableClock extends Clock {

    private Instant now;

    MutableClock(LocalDate start) {
        this.now = start.atStartOfDay(ZoneOffset.UTC).toInstant();
    }

    void setDate(LocalDate date) {
        this.now = date.atStartOfDay(ZoneOffset.UTC).toInstant();
    }

    void advanceDays(long days) {
        this.now = now.plusSeconds(days * 86_400);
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
