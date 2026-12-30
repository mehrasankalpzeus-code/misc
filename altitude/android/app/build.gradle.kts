plugins { id("com.android.application") }

android {
    namespace = "app.altitude"
    compileSdk = 34
    defaultConfig {
        applicationId = "app.altitude"
        minSdk = 26
        targetSdk = 34
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }
    signingConfigs {
        // A fixed key so each new build installs over the last one. Personal sideloaded app only.
        create("alt") {
            storeFile = file("altitude.jks")
            storePassword = "altitude"
            keyAlias = "altitude"
            keyPassword = "altitude"
        }
    }
    buildTypes {
        getByName("debug") { signingConfig = signingConfigs.getByName("alt") }
        getByName("release") { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("alt") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { abortOnError = false; checkReleaseBuilds = false }
}
