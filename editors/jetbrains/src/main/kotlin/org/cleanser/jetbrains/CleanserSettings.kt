package org.cleanser.jetbrains

import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service

@Service(Service.Level.APP)
@State(name = "CleanserSettings", storages = [Storage("Cleanser.xml")])
class CleanserSettings : PersistentStateComponent<CleanserSettings.Data> {
    class Data {
        var enabled: Boolean = false
        var node: String = ""
        var cli: String = ""
    }

    private var data = Data()
    override fun getState(): Data = data
    override fun loadState(state: Data) { data = state }

    companion object {
        fun getInstance(): CleanserSettings = service()
    }
}
