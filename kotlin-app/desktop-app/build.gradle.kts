plugins {
    kotlin("jvm") version "1.9.20"
}

dependencies {
    implementation(kotlin("stdlib"))
    implementation("org.json:json:20231013")

    // Interop COM/Win32 do WebView2 (Edge/Chromium embutido no Windows).
    //
    // Não existe binding JVM oficial do WebView2, então o interop é feito via
    // JNA: chamadas de vtable COM + Win32 (janela, loop de mensagens).
    implementation("net.java.dev.jna:jna:5.17.0")
    implementation("net.java.dev.jna:jna-platform:5.17.0")

    // O WebView2 (Chromium) decodifica WebP/AVIF nativamente, mas o servidor
    // local de imagens continua normalizando os logos (e serve o placeholder
    // quando o CDN devolve 404).
    implementation("com.twelvemonkeys.imageio:imageio-webp:3.15.3")
}

kotlin {
    jvmToolchain(21)
}

// ---------------------------------------------------------------------------
// WebView2Loader.dll (SDK oficial da Microsoft)
//
// A DLL é redistribuída junto do app: o runtime do Edge é instalado pelo
// Windows ( Evergreen Bootstrapper), mas o *loader* faz a ponte COM e precisa
// viajar com o aplicativo.
// ---------------------------------------------------------------------------
val webView2NativeDir = layout.projectDirectory.dir("native")

sourceSets["main"].resources.srcDir(webView2NativeDir)

tasks.register<Copy>("verifyWebView2Loader") {
    description = "Confere se o WebView2Loader.dll (win-x64) está no projeto"
    group = "verification"
    val dll = webView2NativeDir.file("win-x64/WebView2Loader.dll")
    inputs.file(dll)
    doLast {
        if (!dll.asFile.exists()) {
            throw GradleException(
                "WebView2Loader.dll ausente em ${dll.asFile}. " +
                    "Rode tools/fetch-webview2-loader.ps1 para baixar o SDK oficial."
            )
        }
        logger.lifecycle("WebView2Loader.dll: ${dll.asFile.length() / 1024} KB")
    }
}

tasks.named("processResources") {
    dependsOn("verifyWebView2Loader")
}

tasks.register<JavaExec>("runDesktop") {
    group = "application"
    description = "Executa o WebTV Desktop (WebView2 / Edge)"
    classpath = sourceSets["main"].runtimeClasspath
    mainClass.set("com.webtv.MainKt")
    systemProperty("webtv.proxyPlayer", (project.findProperty("proxyPlayer") as String?) ?: "false")
}

tasks.register("printRuntimeClasspath") {
    group = "help"
    description = "Mostra o classpath de runtime (para depurar/forcar o JVM direto)"
    val cp = sourceSets["main"].runtimeClasspath
    doLast {
        println(cp.asPath)
    }
}

tasks.register<JavaExec>("runProbeChannel") {
    group = "verification"
    description = "Diagnostico: fluxo de abertura de canal (tela escura)"
    classpath = sourceSets["main"].runtimeClasspath
    mainClass.set("com.webtv.probe.ProbeChannelLauncher")
}

tasks.register<JavaExec>("runProbeProxyHttp") {
    group = "verification"
    description = "Diagnostico: proxy local de player/HLS (nivel HTTP)"
    classpath = sourceSets["main"].runtimeClasspath
    mainClass.set("com.webtv.probe.ProbeProxyHttp")
}
