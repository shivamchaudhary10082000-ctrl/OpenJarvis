plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
val googleWebClientId = providers.gradleProperty("googleWebClientId").orElse("").get()
val neoApiBaseUrl = providers.gradleProperty("neoApiBaseUrl").orElse("").get()
val neoSigningStoreFile = providers.gradleProperty("neoSigningStoreFile").orNull
val neoSigningStorePassword = providers.gradleProperty("neoSigningStorePassword").orNull
val neoSigningKeyAlias = providers.gradleProperty("neoSigningKeyAlias").orNull
val neoSigningKeyPassword = providers.gradleProperty("neoSigningKeyPassword").orNull
val physicalTestRequested = gradle.startParameter.taskNames.any {
    it.contains("physicalTest", ignoreCase = true)
}
if (physicalTestRequested) {
    require(!neoSigningStoreFile.isNullOrBlank()) { "neoSigningStoreFile is required for physicalTest builds." }
    require(!neoSigningStorePassword.isNullOrBlank()) { "neoSigningStorePassword is required for physicalTest builds." }
    require(!neoSigningKeyAlias.isNullOrBlank()) { "neoSigningKeyAlias is required for physicalTest builds." }
    require(!neoSigningKeyPassword.isNullOrBlank()) { "neoSigningKeyPassword is required for physicalTest builds." }
}

android {
    namespace = "com.neo.client.testharness"
    compileSdk = 36
    signingConfigs {
        create("neoPhysicalTest") {
            storeFile = file(neoSigningStoreFile ?: "missing-neo-test-signing-key.p12")
            storePassword = neoSigningStorePassword
            keyAlias = neoSigningKeyAlias
            keyPassword = neoSigningKeyPassword
        }
    }
    defaultConfig {
        applicationId = "com.neo.client.testharness"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"$googleWebClientId\"")
        buildConfigField("String", "NEO_API_BASE_URL", "\"$neoApiBaseUrl\"")
    }
    buildTypes {
        create("physicalTest") {
            initWith(getByName("debug"))
            signingConfig = signingConfigs.getByName("neoPhysicalTest")
            matchingFallbacks += listOf("debug")
        }
    }
    sourceSets["main"].java.srcDirs("../../android")
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isIncludeAndroidResources = true }
}
dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:rules:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
}
