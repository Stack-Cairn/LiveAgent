import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
}

// Same version source as the desktop app; the release tag wins when CI sets it.
val desktopPackage = rootDir.resolve("../../agent-gui/package.json")
val appVersion = providers.environmentVariable("LIVEAGENT_APP_VERSION").orNull?.takeIf { it.isNotBlank() }
    ?: (JsonSlurper().parse(desktopPackage) as Map<*, *>)["version"] as String
val appVersionCode = providers.environmentVariable("LIVEAGENT_ANDROID_VERSION_CODE").orNull?.toIntOrNull() ?: 1
val keystorePath = providers.environmentVariable("LIVEAGENT_ANDROID_KEYSTORE").orNull?.takeIf { it.isNotBlank() }

android {
    namespace = "com.xiaofei.liveagent.mobile"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.xiaofei.liveagent.mobile"
        minSdk = 26
        // 37 puts LAN access behind a runtime permission; raise it together with that prompt.
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("LIVEAGENT_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("LIVEAGENT_ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("LIVEAGENT_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // Without a keystore the release APK is simply left unsigned.
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    packaging.jniLibs {
        // libkbrain.so and libgateway.so are programs, not libraries: Android only
        // runs them from disk, so the installer has to unpack them.
        useLegacyPackaging = true
        // Already stripped by the Go linker.
        keepDebugSymbols += "**/*.so"
    }

    // bridge.js is shared with the iOS shell.
    sourceSets["main"].assets.directories.add("../../shared")

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    lint {
        warningsAsErrors = true
        // Version bumps are deliberate, not something a build should fail on.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
        // The artwork has no single-colour version; launchers fall back to the full-colour icon.
        disable += "MonochromeLauncherIcon"
    }
}

dependencies {
    implementation("androidx.activity:activity:1.13.1")
    implementation("androidx.core:core:1.20.0")
    implementation("androidx.webkit:webkit:1.18.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16.1")
}

// Without them the APK would install but could not do anything.
val checkPrograms = tasks.register("checkPrograms") {
    val programs = layout.projectDirectory.dir("src/main/jniLibs").asFileTree.matching { include("*/libkbrain.so") }
    doLast {
        if (programs.isEmpty) {
            throw GradleException("K-brain and the Gateway are not built yet. Run: make mobile-android-backend")
        }
    }
}
tasks.matching { it.name == "packageDebug" || it.name == "packageRelease" }.configureEach { dependsOn(checkPrograms) }
