plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.duoscroll"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.duoscroll.live"
        minSdk = 29          // Android 10: needed to capture other apps' sound
        targetSdk = 34
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "0.1." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }   // real phones only, keeps the download small
    }

    signingConfigs {
        // A fixed key so each new build installs over the last one. Only for this test app.
        create("duo") {
            storeFile = file("duoscroll-test.jks")
            storePassword = "duoscroll"
            keyAlias = "duoscroll"
            keyPassword = "duoscroll"
        }
    }
    buildTypes {
        getByName("debug") { signingConfig = signingConfigs.getByName("duo") }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("duo")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    packaging { jniLibs { useLegacyPackaging = true } }
}

dependencies {
    implementation("io.getstream:stream-webrtc-android:1.3.10")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
