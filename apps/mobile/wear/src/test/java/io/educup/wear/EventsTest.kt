package io.educup.wear

import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class EventsTest {
    @Test
    fun offlineCountsRequireALinkAndRecentSync() {
        assertTrue(freshCounts(true, 1000, 901000))
        assertFalse(freshCounts(true, 1000, 901001))
        assertFalse(freshCounts(true, 1000, 999))
        assertFalse(freshCounts(false, 1000, 1000))
        assertFalse(freshCounts(true, 0, 1000))
    }

    @Test
    fun transportsConvergeWithoutCrossingWorkspaces() {
        val org = UUID.randomUUID().toString()
        val id = UUID.randomUUID().toString()
        assertEquals(eventKey(org, id), eventKey(org, id.uppercase()))
        assertNotEquals(eventKey(org, id), eventKey(id, org))
        assertThrows(IllegalArgumentException::class.java) { eventKey(org, "../") }
    }
}
