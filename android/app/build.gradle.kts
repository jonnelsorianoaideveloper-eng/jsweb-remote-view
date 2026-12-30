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
        versionCode = 4
        versionName = "0.7.0"
    }

    // A persistent signing key, so every build is signed the same way and can
    // be installed over the previous one without uninstalling first (which
    // would otherwise wipe the paired-device list). The CI workflow decodes
    // the keystore from a GitHub secret before the build runs; locally (no
    // secret set) this quietly falls back to the normal auto-generated debug
    // signing, so nothing breaks if it's ever built outside of CI.
    signingConfigs {
        create("persistent") {
            val keystorePath = System.getenv("RELEASE_KEYSTORE_PATH")
            if (keystorePath != null) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("RELEASE_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("RELEASE_KEY_ALIAS")
                keyPassword = System.getenv("RELEASE_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            if (System.getenv("RELEASE_KEYSTORE_PATH") != null) {
                signingConfig = signingConfigs.getByName("persistent")
            }
        }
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
