package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class CatalogTest {

    private Catalog catalog;

    @BeforeEach
    void setUp() {
        catalog = new Catalog();
        catalog.addBook(new Book("b2", "the left hand of darkness", "Ursula K. Le Guin", "978-0-441-47812-5", 1969));
        catalog.addBook(new Book("b1", "A Wizard of Earthsea", "Ursula K. Le Guin", "9780547773742", 1968));
        catalog.addBook(new Book("b3", "Out of the Silent Planet", "C. S. Lewis", "", 1938));
    }

    @Test
    void rejectsDuplicateBookId() {
        assertThrows(IllegalArgumentException.class,
                () -> catalog.addBook(new Book("b1", "Other", "Someone", "", 2001)));
    }

    @Test
    void addingCopyOfUnknownBookFails() {
        assertThrows(NotFoundException.class, () -> catalog.addCopy("nope", "c1"));
    }

    @Test
    void rejectsDuplicateCopyId() {
        catalog.addCopy("b1", "c1");
        assertThrows(IllegalArgumentException.class, () -> catalog.addCopy("b2", "c1"));
    }

    @Test
    void findsByIsbnIgnoringHyphens() {
        assertEquals("b2", catalog.findByIsbn("9780441478125").orElseThrow().id());
        assertTrue(catalog.findByIsbn("  ").isEmpty());
    }

    @Test
    void titleSearchIsCaseInsensitiveAndSortedByTitle() {
        List<Book> found = catalog.searchByTitle("OF");

        assertEquals(List.of("b1", "b3", "b2"), found.stream().map(Book::id).toList());
    }

    @Test
    void blankTitleSearchMatchesNothing() {
        assertTrue(catalog.searchByTitle(" ").isEmpty());
    }

    @Test
    void availableCopiesExcludeLentAndRepairedCopies() {
        catalog.addCopy("b1", "c1");
        BookCopy lent = catalog.addCopy("b1", "c2");
        catalog.addCopy("b1", "c3");
        catalog.markOnLoan(lent);
        catalog.sendToRepair("c3");

        assertEquals(List.of("c1"), catalog.availableCopies("b1").stream().map(BookCopy::id).toList());
        assertEquals(3, catalog.copiesOf("b1").size());
    }

    @Test
    void repairRoundTrip() {
        catalog.addCopy("b1", "c1");
        catalog.sendToRepair("c1");
        assertEquals(CopyStatus.IN_REPAIR, catalog.getCopy("c1").status());

        catalog.returnFromRepair("c1");
        assertEquals(CopyStatus.AVAILABLE, catalog.getCopy("c1").status());
    }

    @Test
    void cannotSendLentCopyToRepair() {
        BookCopy copy = catalog.addCopy("b1", "c1");
        catalog.markOnLoan(copy);

        assertThrows(CopyUnavailableException.class, () -> catalog.sendToRepair("c1"));
    }
}
