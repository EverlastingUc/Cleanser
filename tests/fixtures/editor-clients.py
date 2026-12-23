"""Exercise editor adapters without requiring a GUI editor."""
import ctypes
import ctypes.util
import os
from pathlib import Path
import sys
import tempfile
import types

root = Path(__file__).resolve().parents[2]


def sublime_client():
    settings = {}
    sublime = types.ModuleType("sublime")
    sublime.load_settings = lambda name: settings

    class StartError(Exception):
        pass

    class Plugin:
        registered = False

        @classmethod
        def register(cls):
            cls.registered = True

        @classmethod
        def unregister(cls):
            cls.registered = False

    package = types.ModuleType("LSP")
    api = types.ModuleType("LSP.plugin")
    api.LspPlugin = Plugin
    api.PluginStartError = StartError
    sys.modules.update({"sublime": sublime, "LSP": package, "LSP.plugin": api})
    scope = {}
    script = root / "editors/sublime/LSP-cleanser/plugin.py"
    exec(compile(script.read_text(), str(script), "exec"), scope)
    plugin = scope["LspCleanserPlugin"]
    scope["plugin_loaded"]()
    assert plugin.registered
    context = types.SimpleNamespace(configuration=types.SimpleNamespace(command=[]))
    try:
        plugin.on_pre_start_async(context)
        raise AssertionError("Missing paths should be rejected")
    except StartError:
        pass
    with tempfile.TemporaryDirectory() as directory:
        cli = Path(directory) / "cli.js"
        cli.write_text("export {};")
        settings.update(cleanser_node=sys.executable, cleanser_cli=str(cli))
        plugin.on_pre_start_async(context)
        assert context.configuration.command == [sys.executable, str(cli), "lsp"]
        settings["cleanser_cli"] = "relative.js"
        try:
            plugin.on_pre_start_async(context)
            raise AssertionError("Relative paths should be rejected")
        except StartError:
            pass
    scope["plugin_unloaded"]()
    assert not plugin.registered


def neovim_client():
    library = ctypes.util.find_library("lua5.4") or ctypes.util.find_library("lua5.3")
    if not library:
        sys.exit(77)
    lua = ctypes.CDLL(library)
    lua.luaL_newstate.restype = ctypes.c_void_p
    lua.luaL_openlibs.argtypes = [ctypes.c_void_p]
    lua.lua_pushstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lua.lua_setglobal.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lua.luaL_loadstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lua.lua_pcallk.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int,
                              ctypes.c_int, ctypes.c_longlong, ctypes.c_void_p]
    lua.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
    lua.lua_tolstring.restype = ctypes.c_char_p
    lua.lua_close.argtypes = [ctypes.c_void_p]
    state = lua.luaL_newstate()
    if not state:
        raise RuntimeError("Cannot create Lua state")
    try:
        lua.luaL_openlibs(state)
        plugin = root / "editors/neovim/lua/cleanser/init.lua"
        lua.lua_pushstring(state, os.fsencode(plugin))
        lua.lua_setglobal(state, b"plugin_path")
        code = b'''
          local config, enabled
          vim = {
            fn = {
              has = function() return 1 end,
              executable = function(p) return p == "/node" and 1 or 0 end,
              filereadable = function(p) return p == "/cli.js" and 1 or 0 end,
            },
            lsp = {
              config = function(name, value) assert(name == "cleanser"); config = value end,
              enable = function(name) enabled = name end,
            },
          }
          local plugin = dofile(plugin_path)
          assert(not pcall(plugin.setup, {node="node", cli="/cli.js"}))
          assert(not pcall(plugin.setup, {node="/missing", cli="/cli.js"}))
          plugin.setup({node="/node", cli="/cli.js"})
          assert(enabled == "cleanser" and config.cmd[1] == "/node")
          assert(config.cmd[2] == "/cli.js" and config.cmd[3] == "lsp")
          assert(config.root_markers[1] == ".cleanser.clns")
          local found = false
          for _, ft in ipairs(config.filetypes) do if ft == "sql" then found = true end end
          assert(found)
        '''
        status = lua.luaL_loadstring(state, code)
        if status == 0:
            status = lua.lua_pcallk(state, 0, 0, 0, 0, None)
        if status:
            raise AssertionError(lua.lua_tolstring(state, -1, None).decode())
    finally:
        lua.lua_close(state)


if __name__ == "__main__":
    {"sublime": sublime_client, "neovim": neovim_client}[sys.argv[1]]()
