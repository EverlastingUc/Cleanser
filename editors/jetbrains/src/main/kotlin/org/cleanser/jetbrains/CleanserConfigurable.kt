package org.cleanser.jetbrains

import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.ConfigurationException
import java.awt.BorderLayout
import java.awt.GridLayout
import javax.swing.JCheckBox
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.JPanel
import javax.swing.JTextField

class CleanserConfigurable : Configurable {
    private val enabled = JCheckBox("Enable Cleanser for trusted projects")
    private val node = JTextField()
    private val cli = JTextField()
    private var panel: JPanel? = null
    override fun getDisplayName(): String = "Cleanser"

    override fun createComponent(): JComponent {
        val fields = JPanel(GridLayout(0, 1, 0, 6))
        fields.add(enabled)
        fields.add(JLabel("Absolute path to Node.js executable"))
        fields.add(node)
        fields.add(JLabel("Absolute path to Cleanser src/cli.js"))
        fields.add(cli)
        fields.add(JLabel("Reopen the project after changing these settings."))
        return JPanel(BorderLayout()).also {
            it.add(fields, BorderLayout.NORTH)
            panel = it
            reset()
        }
    }

    override fun isModified(): Boolean {
        val state = CleanserSettings.getInstance().state
        return enabled.isSelected != state.enabled || node.text.trim() != state.node || cli.text.trim() != state.cli
    }

    @Throws(ConfigurationException::class)
    override fun apply() {
        val nodePath = node.text.trim()
        val cliPath = cli.text.trim()
        if (enabled.isSelected && !LaunchPaths.valid(nodePath, cliPath)) {
            throw ConfigurationException("Choose valid absolute paths to Node.js and the Cleanser CLI.")
        }
        val state = CleanserSettings.getInstance().state
        state.enabled = enabled.isSelected
        state.node = nodePath
        state.cli = cliPath
    }

    override fun reset() {
        val state = CleanserSettings.getInstance().state
        enabled.isSelected = state.enabled
        node.text = state.node
        cli.text = state.cli
    }

    override fun disposeUIResources() { panel = null }
}
