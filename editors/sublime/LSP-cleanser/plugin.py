import os

import sublime
from LSP.plugin import LspPlugin, PluginStartError


class LspCleanserPlugin(LspPlugin):
    @classmethod
    def on_pre_start_async(cls, context):
        settings = sublime.load_settings("LSP-cleanser.sublime-settings")
        node = settings.get("cleanser_node", "")
        cli = settings.get("cleanser_cli", "")
        if not (
            isinstance(node, str) and isinstance(cli, str)
            and os.path.isabs(node) and os.path.isabs(cli)
            and os.path.isfile(node) and os.access(node, os.X_OK)
            and os.path.isfile(cli) and os.access(cli, os.R_OK)
        ):
            raise PluginStartError(
                "Set cleanser_node and cleanser_cli to absolute paths in LSP-cleanser Settings."
            )
        context.configuration.command = [node, cli, "lsp"]


def plugin_loaded():
    LspCleanserPlugin.register()


def plugin_unloaded():
    LspCleanserPlugin.unregister()
