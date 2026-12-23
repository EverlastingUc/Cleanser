package org.cleanser.jetbrains

import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.platform.lsp.api.LspServerSupportProvider
import com.intellij.platform.lsp.api.ProjectWideLspServerDescriptor

class CleanserLspProvider : LspServerSupportProvider {
    override fun fileOpened(
        project: Project,
        file: VirtualFile,
        serverStarter: LspServerSupportProvider.LspServerStarter
    ) {
        val settings = CleanserSettings.getInstance().state
        if (!TrustedProjects.isProjectTrusted(project) || !settings.enabled ||
            !LaunchPaths.valid(settings.node, settings.cli) || !supported(file.extension)) return
        // Snapshot paths so changes to settings cannot alter a running launch.
        serverStarter.ensureServerStarted(CleanserDescriptor(project, settings.node, settings.cli))
    }

    companion object {
        private val extensions = setOf(
            "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "jsonc",
            "html", "css", "scss", "yaml", "yml", "md", "vue", "svelte", "astro",
            "toml", "xml", "svg", "sql", "sh", "bash", "zsh", "ksh", "bats",
            "ps1", "psm1", "psd1", "java", "php", "py", "c", "cpp", "cc", "cxx",
            "hpp", "rs", "cs", "go", "rb", "swift", "kt", "dart", "lua"
        )
        fun supported(extension: String?): Boolean = extension?.lowercase(java.util.Locale.ROOT) in extensions
    }
}

private class CleanserDescriptor(
    private val currentProject: Project,
    private val node: String,
    private val cli: String
) : ProjectWideLspServerDescriptor(currentProject, "Cleanser") {
    override fun isSupportedFile(file: VirtualFile): Boolean = CleanserLspProvider.supported(file.extension)

    override fun createCommandLine(): GeneralCommandLine {
        check(TrustedProjects.isProjectTrusted(currentProject)) { "Cleanser requires a trusted project." }
        val command = LaunchPaths.command(node, cli)
        return GeneralCommandLine(command).withWorkDirectory(currentProject.basePath)
    }
}
