package org.cleanser.jetbrains

import java.nio.file.Files
import java.nio.file.InvalidPathException
import java.nio.file.Path

/** Paths are supplied by the user in application settings, never by the project. */
object LaunchPaths {
    fun valid(node: String, cli: String): Boolean {
        return try {
            val nodeFile = Path.of(node)
            val cliFile = Path.of(cli)
            nodeFile.isAbsolute && cliFile.isAbsolute &&
                Files.isRegularFile(nodeFile) && Files.isExecutable(nodeFile) &&
                Files.isRegularFile(cliFile) && Files.isReadable(cliFile) &&
                cliFile.fileName.toString().endsWith(".js", ignoreCase = true)
        } catch (_: InvalidPathException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    fun command(node: String, cli: String): List<String> {
        require(valid(node, cli)) { "Choose absolute paths to Node.js and the Cleanser CLI." }
        return listOf(node, cli, "lsp")
    }
}
