package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

class BookTest {

    @Test
    void trimsTextFields() {
        Book book = new Book(" b1 ", "  Dune ", " Frank Herbert", null, 1965);

        assertEquals("b1", book.id());
        assertEquals("Dune", book.title());
        assertEquals("Frank Herbert", book.author());
        assertEquals("", book.isbn());
    }

    @Test
    void rejectsBlankTitle() {
        assertThrows(IllegalArgumentException.class, () -> new Book("b1", "  ", "Someone", "", 2000));
    }

    @Test
    void rejectsNegativeYear() {
        assertThrows(IllegalArgumentException.class, () -> new Book("b1", "Title", "Someone", "", -1));
    }
}
