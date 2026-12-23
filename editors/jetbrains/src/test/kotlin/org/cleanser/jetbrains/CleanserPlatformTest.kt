package org.cleanser.jetbrains

import com.intellij.testFramework.fixtures.BasePlatformTestCase

class CleanserPlatformTest : BasePlatformTestCase() {
    fun testSupportedFilesUseVirtualFileExtensions() {
        val sql = myFixture.configureByText("example.sql", "SELECT 1;")
        assertTrue(CleanserLspProvider.supported(sql.virtualFile.extension))
        val binary = myFixture.configureByText("example.txt", "plain text")
        assertFalse(CleanserLspProvider.supported(binary.virtualFile.extension))
    }

    fun testSettingsAreDisabledByDefault() {
        val state = CleanserSettings.Data()
        assertFalse(state.enabled)
        assertEquals("", state.node)
        assertEquals("", state.cli)
    }
}
