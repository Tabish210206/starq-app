import java.net.URI
import java.util.Locale
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val clientEnvFile = rootProject.file("../.env")
val uploadKeyFile = rootProject.file("key.properties")
val uploadKey = Properties().apply {
    if (uploadKeyFile.isFile) uploadKeyFile.inputStream().use { load(it) }
}
val uploadStore = uploadKey.getProperty("storeFile")?.takeIf { it.isNotBlank() }
    ?.let { rootProject.file(it) }

fun isReleaseApiUrl(value: String): Boolean {
    val url = runCatching { URI(value) }.getOrNull() ?: return false
    val host = url.host?.lowercase(Locale.ROOT)?.trimEnd('.') ?: return false
    // Require a DNS name, not an IP literal (including alternate IPv4 forms).
    if (!Regex("""(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*""").matches(host)) return false
    val reserved = listOf(
        "localhost", "local", "localdomain", "internal", "test", "invalid", "example",
        "home.arpa", "example.com", "example.net", "example.org",
        "placeholder.com", "yourdomain.com", "yourproductiondomain.com",
    )
    return url.scheme.equals("https", ignoreCase = true) &&
        url.rawUserInfo == null && url.rawQuery == null && url.rawFragment == null &&
        (url.port == -1 || url.port in 1..65535) &&
        url.rawPath in setOf("/api/v1", "/api/v1/") &&
        reserved.none { host == it || host.endsWith(".$it") }
}

val validateReleaseInputs = tasks.register("validateReleaseInputs") {
    doLast {
        require(uploadKeyFile.isFile) {
            "Release signing requires android/key.properties. See docs/ANDROID_RELEASE.md."
        }
        for (name in listOf("storeFile", "storePassword", "keyAlias", "keyPassword")) {
            require(!uploadKey.getProperty(name).isNullOrBlank()) {
                "Release signing requires $name in android/key.properties."
            }
        }
        require(uploadStore?.isFile == true) {
            "Release signing keystore (storeFile in android/key.properties) does not exist."
        }
        require(clientEnvFile.isFile) {
            "Android release requires a public-only .env in the project root. See docs/ANDROID_RELEASE.md."
        }
        val publicValues = mapOf(
            "API_BASE_URL" to Regex("""\S+"""),
            "GOOGLE_MAPS_API_KEY" to Regex("""AIza[A-Za-z0-9_-]{35}"""),
            "RAZORPAY_KEY_ID" to Regex("""(?:rzp_(?:live|test)_[A-Za-z0-9]+)?"""),
            "APP_ENV" to Regex("production"),
            "FIREBASE_API_KEY" to Regex("""AIza[A-Za-z0-9_-]{35}"""),
            "FIREBASE_APP_ID" to Regex("""1:[0-9]+:android:[0-9a-f]+"""),
            "FIREBASE_SENDER_ID" to Regex("""[0-9]+"""),
            "FIREBASE_PROJECT_ID" to Regex("""[a-z0-9-]+"""),
            "GOOGLE_SERVER_CLIENT_ID" to Regex("""[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com"""),
        )
        val seen = mutableSetOf<String>()
        var apiUrl = ""
        clientEnvFile.forEachLine { line ->
            if (line.isNotBlank()) {
                val key = line.substringBefore('=')
                val value = line.substringAfter('=', "")
                val allowed = publicValues[key]
                // The entire asset is bundled. Reject comments and unrecognized lines too.
                require('=' in line && allowed != null && allowed.matches(value) && seen.add(key)) {
                    "Release .env must contain only unique public KEY=VALUE settings. See docs/ANDROID_RELEASE.md."
                }
                if (key == "API_BASE_URL") apiUrl = value
            }
        }
        require(isReleaseApiUrl(apiUrl)) {
            "Release .env API_BASE_URL must be HTTPS with a public API hostname and /api/v1 path."
        }
        require("GOOGLE_MAPS_API_KEY" in seen) {
            "Release .env requires the Play-restricted GOOGLE_MAPS_API_KEY."
        }
    }
}

// Debug Google Maps key: put MAPS_API_KEY=AIza... in android/local.properties (not committed).
// Release builds use only the validated GOOGLE_MAPS_API_KEY from .env.
val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
// Also read GOOGLE_MAPS_API_KEY from the app's .env so one key serves both Dart and Android.
val envMapsKey: String? = clientEnvFile.takeIf { it.isFile }?.readLines()
    ?.firstOrNull { it.trim().startsWith("GOOGLE_MAPS_API_KEY=") }
    ?.substringAfter("=")?.trim()?.trim('"')?.takeIf { it.isNotEmpty() }
val mapsApiKey: String = (localProps.getProperty("MAPS_API_KEY") ?: envMapsKey ?: System.getenv("MAPS_API_KEY") ?: "")

androidComponents.onVariants(androidComponents.selector().withBuildType("release")) { variant ->
    val name = variant.name.replaceFirstChar { it.uppercaseChar() }
    val guardedTasks = setOf("pre${name}Build", "compileFlutterBuild$name", "validateSigning$name")
    tasks.matching { it.name in guardedTasks }.configureEach {
        dependsOn(validateReleaseInputs)
    }
    variant.manifestPlaceholders.put("MAPS_API_KEY", envMapsKey ?: "")
}

android {
    namespace = "com.starq.app"
    compileSdk = 36
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "com.starq.app"
        minSdk = flutter.minSdkVersion
        targetSdk = 36
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        manifestPlaceholders["MAPS_API_KEY"] = mapsApiKey
    }

    signingConfigs {
        create("release") {
            storeFile = uploadStore
            storePassword = uploadKey.getProperty("storePassword")
            keyAlias = uploadKey.getProperty("keyAlias")
            keyPassword = uploadKey.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
