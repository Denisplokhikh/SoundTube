plugins {
    kotlin("jvm") version "2.5.0"
    application
}
repositories {
    mavenCentral()
    maven("https://jitpack.io") { content { includeGroupByRegex("com[.]github[.].*") } }
}
dependencies {
    implementation("com.github.MetrolistGroup.innertubex:innertubex:v0.14.0")
    implementation("io.ktor:ktor-client-okhttp:3.6.2")
    implementation("io.ktor:ktor-client-content-negotiation:3.6.2")
    implementation("io.ktor:ktor-serialization-kotlinx-json:3.6.2")
}
application { mainClass.set("MainKt") }
