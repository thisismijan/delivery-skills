package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class CatalogFindByAuthorAcceptanceTest {

    private Catalog catalog;

    @BeforeEach
    void setUp() {
        catalog = new Catalog();
        catalog.addBook(new Book("b9", "mort", "Terry Pratchett", "", 1987));
        catalog.addBook(new Book("b2", "Guards! Guards!", "TERRY PRATCHETT", "", 1989));
        catalog.addBook(new Book("b10", "Mort", "terry pratchett", "", 1987));
        catalog.addBook(new Book("b4", "Good Omens", "Terry Pratchett and Neil Gaiman", "", 1990));
        catalog.addBook(new Book("b5", "The Dispossessed", "Ursula K. Le Guin", "", 1974));
        catalog.addBook(new Book("b6", "Anansi Boys", "Neil Gaiman", "", 2005));
    }

    private static List<String> ids(List<Book> books) {
        return books.stream().map(Book::id).toList();
    }

    @Test
    void matchesIgnoringCaseAndSurroundingSpaces() {
        List<Book> found = catalog.findByAuthor("  terry PRATCHETT ");

        assertEquals(3, found.size());
        assertTrue(ids(found).containsAll(List.of("b9", "b2", "b10")));
    }

    @Test
    void partOfANameDoesNotMatch() {
        assertTrue(catalog.findByAuthor("Le Guin").isEmpty());
        assertEquals(List.of("b6"), ids(catalog.findByAuthor("Neil Gaiman")));
    }

    @Test
    void sortedByTitleIgnoringCaseThenById() {
        assertEquals(List.of("b2", "b10", "b9"), ids(catalog.findByAuthor("Terry Pratchett")));
    }

    @Test
    void unknownAuthorGivesEmptyList() {
        assertEquals(List.of(), catalog.findByAuthor("Iain M. Banks"));
    }

    @Test
    void blankNameIsRejected() {
        assertThrows(IllegalArgumentException.class, () -> catalog.findByAuthor(null));
        assertThrows(IllegalArgumentException.class, () -> catalog.findByAuthor(""));
        assertThrows(IllegalArgumentException.class, () -> catalog.findByAuthor("   "));
        assertEquals(6, catalog.allBooks().size());
    }
}
