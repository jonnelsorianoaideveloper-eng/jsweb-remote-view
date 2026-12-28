plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.jsweb.remoteview"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.jsweb.remoteview"
        minSdk = 26
        targetSdk = 36
        versionCode = 2
        versionName = "0.4.0"
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation("io.getstream:stream-webrtc-android:1.3.9")
    implementation("io.socket:socket.io-client:2.1.1") {
        exclude(group = "org.json", module = "json") // Android already has it
    }
}
