plugins {
    id("com.android.application") version "8.2.0" apply false
    id("org.jetbrains.kotlin.android") version "1.9.20" apply false
    // Mesma versao do plugin Kotlin do app Android: os modulos precisam
    // concordar ou o Gradle nao consegue resolver o plugin do submódulo.
    id("org.jetbrains.kotlin.jvm") version "1.9.20" apply false
}
