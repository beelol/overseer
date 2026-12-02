package expo.modules.overseerinstance

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OverseerInstanceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OverseerInstance")
    Function("getInstanceLaunch") {
      if (!BuildConfig.OVERSEER_DEVELOPMENT_BUILD || !isEmulator()) return@Function mapOf("status" to "standard")
      val intent = appContext.currentActivity?.intent ?: return@Function mapOf("status" to "unavailable")
      val keys = intent.extras?.keySet()?.filter { it.startsWith("overseer.") } ?: emptyList()
      if (keys.isEmpty()) return@Function mapOf("status" to "standard")
      val allowed = setOf("overseer.instance", "overseer.host", "overseer.port", "overseer.fingerprint")
      if (keys.toSet() != allowed) return@Function mapOf("status" to "invalid")
      val instance = intent.getStringExtra("overseer.instance") ?: return@Function mapOf("status" to "invalid")
      val host = intent.getStringExtra("overseer.host") ?: return@Function mapOf("status" to "invalid")
      val port = intent.getIntExtra("overseer.port", -1)
      val fingerprint = intent.getStringExtra("overseer.fingerprint") ?: return@Function mapOf("status" to "invalid")
      mapOf("status" to "development", "instance" to instance, "host" to host, "port" to port, "fingerprint" to fingerprint)
    }
  }

  private fun isEmulator(): Boolean =
    Build.FINGERPRINT.startsWith("generic") ||
      Build.FINGERPRINT.contains("emulator") ||
      Build.MODEL.contains("Emulator") ||
      Build.MODEL.contains("Android SDK built for") ||
      Build.PRODUCT.contains("sdk")
}
