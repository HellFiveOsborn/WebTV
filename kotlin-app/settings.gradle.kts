pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "WebTV"
include(":app")
// O app desktop (Win32 + WebView2) volta ao build: e a segunda ponta do
// pareamento de dispositivos (o mesmo servidor local do Android).
include(":desktop-app")
