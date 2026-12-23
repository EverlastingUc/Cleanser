package org.cleanser.jetbrains

import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files

class LaunchPathsTest {
    @Test fun rejectsRelativeMissingAndNonScriptPaths() {
        assertFalse(LaunchPaths.valid("node", "cli.js"))
        val directory = Files.createTempDirectory("cleanser-jetbrains-test")
        try {
            val node = Files.createFile(directory.resolve("node")).toFile()
            node.setExecutable(true)
            val cli = Files.createFile(directory.resolve("cli.js"))
            assertTrue(LaunchPaths.valid(node.absolutePath, cli.toString()))
            assertEquals(listOf(node.absolutePath, cli.toString(), "lsp"), LaunchPaths.command(node.absolutePath, cli.toString()))
            assertFalse(LaunchPaths.valid(node.absolutePath, directory.resolve("missing.js").toString()))
            assertFalse(LaunchPaths.valid(node.absolutePath, node.absolutePath))
        } finally {
            directory.toFile().deleteRecursively()
        }
    }

    @Test fun onlySupportedExtensionsStartTheServer() {
        assertTrue(CleanserLspProvider.supported("TS"))
        assertTrue(CleanserLspProvider.supported("toml"))
        assertTrue(CleanserLspProvider.supported("SQL"))
        assertTrue(CleanserLspProvider.supported("ps1"))
        assertTrue(CleanserLspProvider.supported("swift"))
        assertTrue(CleanserLspProvider.supported("kt"))
        assertTrue(CleanserLspProvider.supported("dart"))
        assertFalse(CleanserLspProvider.supported(null))
        assertFalse(CleanserLspProvider.supported("exe"))
    }
}
