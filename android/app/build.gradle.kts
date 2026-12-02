plugins {
    id("com.android.application")
}

// The page is loaded live from the Mac mini, so app updates never need a new APK.
// Override with -ProomiesUrl=https://... to point at another server.
val roomiesUrl = (findProperty("roomiesUrl") as String?) ?: "https://nates-mac-mini.tailf30962.ts.net"

android {
    namespace = "app.roomies"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.roomies"
        minSdk = 30
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "ROOMIES_URL", "\"$roomiesUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    // FileProvider, for handing the camera app somewhere to save a receipt photo.
    implementation("androidx.core:core-ktx:1.19.1")
}
